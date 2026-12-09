/**
 * The server's hub of the row path: for each connection and each tenant region it delivers the
 * rows of the tables delivered by rows that its member reads, each in the form the member's
 * ability gives it, and keeps what it advertised (the held set) and what it queued on top (the
 * projected set). A subscribe is answered in the tenant's turn, against the device's whole
 * inventory: the rows it lacks, holds at another version or in another form, and the removal of
 * the rows it may no longer hold. The turn only computes and queues; each subscription's sender
 * sends after it.
 */

import { okAsync, ResultAsync } from 'neverthrow'

import type { DataError } from '@workspace/data'
import { defineAbilityFor, type Member } from '@workspace/kernel'

import type { Clock } from '../../clock'
import type { MembershipGeneration } from '../../protocol'
import type { RegionRef } from '../../region-doc'
import { regionRefOf, tenantKeyOf } from '../../region-ref'
import {
  ROW_FRAME_BYTES,
  type RowRefusalReason,
  type RowsSubscribe,
  type RowUpsert,
} from '../../rows'
import { type ReplicaSchema, rowTablesOf } from '../../schema'

import { effectiveRead } from './effective-read'
import { formOf } from './forms'
import { Outbound, type RowSubscriber } from './outbound'
import type { RowAuthority, TenantMember, TenantTurn } from './row-authority.port'
import type { RowStore, StoredRow } from './row-store.port'
import { completed, type Envelope, frameUnits, wholeUnit } from './units'
import { type HeldRow, visibleDiff } from './visible-diff'

export type { RowSubscriber } from './outbound'

export interface RowHubOptions {
  readonly store: RowStore
  readonly authority: RowAuthority
  readonly schema: ReplicaSchema
  readonly clock: Clock
  readonly onError: (error: DataError) => void
  /** The most bytes of one frame; `ROW_FRAME_BYTES` unless a spec needs small frames. */
  readonly frameBytes?: number
}

/** One connection's subscription to one tenant region. */
interface Subscription {
  readonly envelope: Envelope
  /** What the hub advertised: advanced when a unit's last frame was handed to the socket. */
  readonly held: Map<string, HeldRow>
  /** The held set with every queued unit applied. */
  readonly projected: Map<string, HeldRow>
  readonly outbound: Outbound
}

/** The key of a row in a held set. */
export const heldKey = (table: string, id: string): string => `${table}:${id}`

const sameGeneration = (a: MembershipGeneration, b: MembershipGeneration) =>
  a.at === b.at && a.id === b.id

export class RowHub {
  readonly #options: RowHubOptions
  readonly #frameBytes: number
  /** Each connection's subscriptions, by its id, then by region. */
  readonly #subscriptions = new Map<string, Map<string, Subscription>>()

  constructor(options: RowHubOptions) {
    this.#options = options
    this.#frameBytes = options.frameBytes ?? ROW_FRAME_BYTES
  }

  /**
   * Answers `message`, the subscribe of `subscriber` to a tenant region, in the tenant's turn. It
   * replaces the connection's earlier subscription to the region. A member whose membership the
   * directory does not hold, or holds under another generation, is refused `forbidden`; a failed
   * read of the directory or of the rows is reported and sends nothing.
   */
  subscribe(subscriber: RowSubscriber, message: RowsSubscribe): void {
    const ref = regionRefOf(message.region)
    const key = ref === undefined ? undefined : tenantKeyOf(ref)

    this.#drop(subscriber.id, message.region)

    if (ref === undefined || key === undefined) {
      this.#refuse(subscriber, message, 'forbidden')

      return
    }

    void this.#options.authority
      .inTurn(key, (turn) => this.#answer(turn, ref, subscriber, message))
      .match(
        () => {},
        (error) => this.#options.onError(error),
      )
  }

  /** What the hub advertised to the subscription of connection `subscriber` to `region`. */
  held(subscriber: string, region: string): ReadonlyMap<string, HeldRow> {
    return this.#subscriptions.get(subscriber)?.get(region)?.held ?? new Map()
  }

  /** The connection is gone: its subscriptions stop and go. */
  forget(subscriber: string): void {
    for (const subscription of this.#subscriptions.get(subscriber)?.values() ?? []) {
      subscription.outbound.stop()
    }

    this.#subscriptions.delete(subscriber)
  }

  /** Stops every subscription. */
  close(): void {
    for (const subscriber of [...this.#subscriptions.keys()]) {
      this.forget(subscriber)
    }
  }

  /** The answer to a subscribe, computed in the tenant's turn and queued for after it. */
  #answer(
    turn: TenantTurn,
    ref: RegionRef,
    subscriber: RowSubscriber,
    message: RowsSubscribe,
  ): ResultAsync<void, DataError> {
    return turn.member(subscriber.identity).andThen((member) => {
      if (member === undefined || !sameGeneration(member.generation, message.generation)) {
        this.#refuse(subscriber, message, 'forbidden')

        return okAsync(undefined)
      }

      return this.#visible(ref, member).map((visible) => this.#start(subscriber, message, visible))
    })
  }

  /** Every row of the region's row tables `member` reads, each with the form it receives, by key. */
  #visible(
    ref: RegionRef,
    member: TenantMember,
  ): ResultAsync<Map<string, { readonly row: StoredRow; readonly held: HeldRow }>, DataError> {
    const { schema, store } = this.#options
    const tables = rowTablesOf(schema, 'tenant')
    const actor: Member = { id: member.identity, role: member.role }
    const ability = defineAbilityFor(actor, schema)

    return ResultAsync.combine(tables.map((table) => store.rows(ref, table))).map((byTable) => {
      const visible = new Map<string, { readonly row: StoredRow; readonly held: HeldRow }>()

      for (const row of byTable.flat()) {
        if (effectiveRead(actor, schema[row.table], row.values, false)) {
          visible.set(heldKey(row.table, row.id), {
            row,
            held: { version: row.version, form: formOf(ability, row.table, row.values) },
          })
        }
      }

      return visible
    })
  }

  /**
   * Starts the subscription: the rows the device holds unchanged are held at once; the form
   * changes go first as one unit, then the removals and the other rows in units of one frame, the
   * last frame marked complete.
   */
  #start(
    subscriber: RowSubscriber,
    message: RowsSubscribe,
    visible: ReadonlyMap<string, { readonly row: StoredRow; readonly held: HeldRow }>,
  ): void {
    const envelope: Envelope = {
      region: message.region,
      generation: message.generation,
      sub: message.sub,
    }
    const inventory = new Map(
      message.inventory.map(({ table, id, version, form }) => [
        heldKey(table, id),
        { version, form },
      ]),
    )
    const views = new Map([...visible].map(([key, { held }]) => [key, held]))
    const diff = visibleDiff(inventory, views)
    const upsertOf = (key: string): RowUpsert[] => {
      const found = visible.get(key)

      return found === undefined ? [] : [toUpsert(found.row, found.held)]
    }
    const removals = diff.removals.flatMap((key) => {
      const entry = message.inventory.find(({ table, id }) => heldKey(table, id) === key)

      return entry === undefined ? [] : [{ table: entry.table, id: entry.id }]
    })
    const changes = diff.formChanges.flatMap(upsertOf)
    const units = completed(envelope, [
      ...(changes.length > 0 ? [wholeUnit(envelope, changes, [], this.#frameBytes)] : []),
      ...frameUnits(envelope, diff.upserts.flatMap(upsertOf), removals, this.#frameBytes),
    ])
    const subscription: Subscription = {
      envelope,
      held: new Map(diff.unchanged.flatMap((key) => heldOf(views, key))),
      projected: new Map(views),
      outbound: new Outbound(subscriber, this.#options.clock, this.#frameBytes),
    }

    this.#drop(subscriber.id, message.region)
    this.#subscriptionsOf(subscriber.id).set(message.region, subscription)

    for (const unit of units) {
      subscription.outbound.enqueue(unit, () => {
        for (const frame of unit.frames) {
          if (frame.type === 'rows') {
            for (const { table, id } of frame.removals) {
              subscription.held.delete(heldKey(table, id))
            }

            for (const { table, id, version, form } of frame.upserts) {
              subscription.held.set(heldKey(table, id), { version, form })
            }
          }
        }
      })
    }
  }

  /** Refuses `message` with `reason`, its subscription id named, and nothing else. */
  #refuse(subscriber: RowSubscriber, message: RowsSubscribe, reason: RowRefusalReason): void {
    const outbound = new Outbound(subscriber, this.#options.clock, this.#frameBytes)

    outbound.enqueue(
      {
        id: crypto.randomUUID(),
        frames: [
          {
            type: 'row-refused',
            region: message.region,
            generation: message.generation,
            sub: message.sub,
            reason,
          },
        ],
      },
      () => {},
    )
  }

  #subscriptionsOf(subscriber: string): Map<string, Subscription> {
    const known = this.#subscriptions.get(subscriber)

    if (known !== undefined) {
      return known
    }

    const created = new Map<string, Subscription>()

    this.#subscriptions.set(subscriber, created)

    return created
  }

  /** Stops and forgets the connection's subscription to `region`, if any. */
  #drop(subscriber: string, region: string): void {
    const subscriptions = this.#subscriptions.get(subscriber)

    subscriptions?.get(region)?.outbound.stop()
    subscriptions?.delete(region)
  }
}

/** A row as a member receives it in `held`'s form: a reader's carries no stamp and no document. */
function toUpsert(row: StoredRow, held: HeldRow): RowUpsert {
  const plain = {
    table: row.table,
    id: row.id,
    version: row.version,
    form: held.form,
    values: { ...row.values },
  }

  return held.form === 'writer'
    ? { ...plain, stamps: { ...row.stamps }, documents: { ...row.documents } }
    : plain
}

const heldOf = (views: ReadonlyMap<string, HeldRow>, key: string): Array<[string, HeldRow]> => {
  const held = views.get(key)

  return held === undefined ? [] : [[key, held]]
}
