import { type DataError, tenantRegionId } from '@workspace/data'
import type { Clock, RegionDoc } from '@workspace/replica'
import {
  createRowSync,
  type RowSync,
  type RowSyncRefusal,
  type RowTransport,
} from '@workspace/replica/rows'
import {
  type ChannelState,
  createSyncEngine,
  type SyncEngine,
  type SyncEngineOptions,
  type SyncHints,
  type SyncTransport,
} from '@workspace/replica/sync'

import type { RowSpace } from '../tenant-space'

export type Visibility = 'visible' | 'hidden'

/** Whether this tab leads the browser's sync, and the state of its channel to the gateway. */
export interface SyncState {
  readonly leader: boolean
  readonly channel: ChannelState
}

/** The state of a tab that does not lead. */
export const FOLLOWING: SyncState = { leader: false, channel: 'down' }

export interface LeadingEngineOptions {
  /** The region documents an engine syncs, read each time one starts. */
  readonly regions: () => readonly RegionDoc[]
  /** The rows of each open organisation: each gets a row sync of its own over the same channel. */
  readonly rowSpaces: () => readonly RowSpace[]
  /** Builds the channel to the gateway for each new engine; the row syncs share it. */
  readonly transport: () => SyncTransport & RowTransport
  readonly clock: Clock
  /** Who inverse commits of rejected batches are written as: the identity. */
  readonly actor: string
  readonly hints: SyncHints
  readonly replaceRegion: SyncEngineOptions['replaceRegion']
  readonly onState: (state: SyncState) => void
  /** The rows of organisation `key`, or their outbox, changed on this tab's row sync. */
  readonly onRowsChanged: (key: string) => void
  /** Commands of rows of organisation `key` the device dropped: refused, or overtaken by the gateway. */
  readonly onRowsRefused: (key: string, refusal: RowSyncRefusal) => void
  /** Hears what the current engine reports; what a stopped one reports is dropped. */
  readonly onError: (error: DataError) => void
}

/** How long a sign-out waits for the rows' outboxes to drain over a channel that is up. */
const ROWS_DRAIN_MS = 10_000

/**
 * The sync engine of a tab while it leads the identity's sync: a new engine over a new channel
 * each time the tab starts to lead (an engine never starts twice), none while another tab leads.
 * A change of the regions replaces it, also while a sign-out drains through it, which then ends
 * `offline`. Work a stopped engine still had under way fails once the database closes under it;
 * that is not reported: what it did not store, the next leader pulls again.
 */
export class LeadingEngine {
  readonly #options: LeadingEngineOptions
  #engine: SyncEngine | undefined
  /** The row sync of each open organisation, while this tab leads. */
  #rows: readonly RowSync[] = []
  #visibility: Visibility = 'visible'
  #stopped = false

  constructor(options: LeadingEngineOptions) {
    this.#options = options
  }

  /** The engine of this tab, while it leads. */
  get current(): SyncEngine | undefined {
    return this.#engine
  }

  /** This tab starts to lead: a new engine over a new channel. Nothing once stopped. */
  lead(): void {
    if (this.#engine || this.#stopped) {
      return
    }

    const options = this.#options
    const transport = options.transport()
    const engine = createSyncEngine({
      regions: options.regions(),
      transport,
      clock: options.clock,
      actor: options.actor,
      onState: ({ channel }) => {
        if (this.#engine === engine) {
          options.onState({ leader: true, channel })
        }
      },
      onSettled: () => options.hints.post('settled'),
      replaceRegion: options.replaceRegion,
      onError: (error) => {
        if (this.#engine === engine) {
          options.onError(error)
        }
      },
    })

    const rows = options.rowSpaces().map((space) =>
      createRowSync({
        region: tenantRegionId(space.key),
        generation: space.generation,
        local: space.rows,
        transport,
        onRefused: (refusal) => {
          if (this.#engine === engine) {
            options.onRowsRefused(space.key, refusal)
          }
        },
        onChanged: () => options.onRowsChanged(space.key),
      }),
    )

    this.#engine = engine
    this.#rows = rows
    engine.visibility(this.#visibility)
    options.onState({ leader: true, channel: 'down' })
    engine.start()

    for (const sync of rows) {
      sync.start()
    }
  }

  /** Rows wait in an outbox: each row sync sends what it may. */
  drainRows(): void {
    for (const sync of this.#rows) {
      sync.drain()
    }
  }

  /**
   * Resolves once the regions settled (`SyncEngine.settled`) and every row sync holds a complete
   * subscription with nothing unsent; rejects after `timeoutMs`, or when this tab does not lead.
   */
  async settled(timeoutMs: number): Promise<void> {
    const engine = this.#engine

    if (!engine) {
      throw new Error('this tab does not lead the sync')
    }

    await engine.settled(timeoutMs)

    const rows = await Promise.all(this.#rows.map((sync) => sync.settled(timeoutMs)))

    if (!rows.every(Boolean)) {
      throw new Error(`the rows did not settle within ${timeoutMs} ms`)
    }
  }

  /** The regions changed: a leading tab replaces its engine with a new one over a new channel; a follower has none. */
  relead(): void {
    const engine = this.#engine

    if (!engine) {
      return
    }

    this.#engine = undefined
    engine.stop()
    this.#stopRows()
    this.lead()
  }

  /** Another tab leads now: this one stops syncing. */
  follow(): void {
    const engine = this.#engine

    this.#engine = undefined
    engine?.stop()
    this.#stopRows()
    this.#options.onState(FOLLOWING)
  }

  /** The tab was shown or hidden: the engine's cadence follows; a follower tells the leader it is in view. */
  visibility(state: Visibility): void {
    this.#visibility = state

    if (this.#engine) {
      this.#engine.visibility(state)
    } else if (state === 'visible') {
      this.#options.hints.post('visible')
    }
  }

  /**
   * Has the engine sign the device out (`SyncEngine.signOut`), once the rows' outboxes drained
   * within `ROWS_DRAIN_MS` over a channel that is up: rows left unsent answer `offline` and stay
   * on the device. `offline` while this tab does not lead.
   */
  async signOut(network: { readonly online: boolean }): Promise<'signed-out' | 'offline'> {
    const engine = this.#engine

    if (!engine) {
      return 'offline'
    }

    const drained = await Promise.all(
      this.#rows.map((sync) => sync.settled(network.online ? ROWS_DRAIN_MS : 0)),
    )

    return drained.every(Boolean) ? engine.signOut(network) : 'offline'
  }

  /** After a sign-out that asked the gateway in vain, which stopped its channel: a new engine replaces it. */
  resume(): void {
    if (this.#engine?.channelStopped()) {
      this.relead()
    }
  }

  /** Stops the engine for good: no new one starts. */
  stop(): void {
    const engine = this.#engine

    this.#stopped = true
    this.#engine = undefined
    engine?.stop()
    this.#stopRows()
  }

  #stopRows(): void {
    for (const sync of this.#rows) {
      sync.stop()
    }

    this.#rows = []
  }
}
