/** The simulated devices of a load run: opening each one, its writes, and its retirement. */

import { replicaSchema } from '@workspace/database/replica-schema'
import { RegionDoc } from '@workspace/replica'
import type { MembershipGeneration, ServerMessage } from '@workspace/replica/protocol'
import { tabPeers } from '@workspace/replica/rows'

import { noteCommands } from '../../../src/sync/__fixtures__/note'
import { newRowId, rowCommandOf, type SignedIn } from '../../smoke'
import type { RowSubscription } from '../device-rows'
import { LoadDevice } from '../load-device'
import type { Step } from '../metrics'
import { RowInventory } from '../row-inventory'

import { organise, signUp } from './accounts'
import { inParallel } from './pacing'
import { awaitOpen, cameFor, simHandlers } from './sim-handlers'
import { fail, type Run, type Sim } from './state'

const OPEN_TIMEOUT_MS = 30_000
const HANDSHAKE_TIMEOUT_MS = 30_000

/** The version the server gives a row it creates: a note's first receipt is at it. */
const CREATED_VERSION = 1

/** The address of the sync socket of the gateway of `run`. */
export function syncUrl(run: Run): string {
  return `${run.base.replace(/^http/, 'ws')}/sync`
}

/** The generation of the membership a welcome names for `region`; none when it names none. */
export function generationIn(
  welcome: Extract<ServerMessage, { readonly type: 'welcome' }>,
  region: string,
): MembershipGeneration | undefined {
  return welcome.memberships.find(({ tenant }) => `tenant:${tenant.key}` === region)?.generation
}

/**
 * Subscribes `sim`'s rows on `device` under `generation` with what the sim holds. The sim is
 * caught up once this subscription completes; a later subscription replaces it, so the
 * completion of an earlier one, on an earlier socket, never counts.
 */
export function subscribeRows(
  sim: Sim,
  device: LoadDevice,
  generation: MembershipGeneration,
): RowSubscription {
  const rows = device.rowSubscribe(sim.region, generation, sim.inventory)

  sim.rows = rows
  sim.rowComplete = false
  rows.rowsComplete().then(
    () => {
      if (sim.rows === rows) sim.rowComplete = true
    },
    () => undefined,
  )

  return rows
}

/**
 * Opens the device of an account, subscribes it to its region and to its rows, and waits for
 * the snapshot and the rows' `complete`. A device whose open fails, whose snapshot fails to
 * import, that is not open within 30 s (`openTimeoutMs`), or that hears an error or a close
 * before it is open, is counted as an error and dropped: `undefined`.
 */
export async function openSim(
  run: Run,
  account: SignedIn,
  region: string,
  n: number,
  openTimeoutMs = OPEN_TIMEOUT_MS,
): Promise<Sim | undefined> {
  const sim: Sim = {
    label: `dev${n}`,
    account,
    region,
    doc: RegionDoc.inMemory('tenant', region),
    device: undefined,
    generation: undefined,
    inventory: new RowInventory(),
    peers: tabPeers(),
    rows: undefined,
    rowComplete: false,
    imports: Promise.resolve(),
    writer: false,
    retired: false,
    batch: 0,
    timer: undefined,
  }
  const { opening, waiting } = awaitOpen()
  let timeout: ReturnType<typeof setTimeout> | undefined

  try {
    const { device, welcome } = await LoadDevice.open(
      syncUrl(run),
      account.token,
      simHandlers(run, sim, opening),
      { timeoutMs: HANDSHAKE_TIMEOUT_MS, device: account.device },
    )

    timeout = setTimeout(
      () =>
        opening.reject(
          new Error(`its snapshot and its rows did not come within ${openTimeoutMs / 1000} s`),
        ),
      openTimeoutMs,
    )

    sim.device = device
    sim.generation =
      generationIn(welcome, region) ?? fail(`welcomed with no membership of ${region}`)
    device.subscribe(region)
    subscribeRows(sim, device, sim.generation)
      .rowsComplete()
      .then(
        () => cameFor(opening, 'rowsComplete'),
        (cause: unknown) =>
          opening.reject(cause instanceof Error ? cause : new Error(String(cause))),
      )
    await waiting
    run.live.set(region, (run.live.get(region) ?? 0) + 1)

    return sim
  } catch (cause) {
    run.counters.errors++
    console.error(
      `${sim.label}: dropped: ${cause instanceof Error ? cause.message : String(cause)}`,
    )
    sim.device?.close()
    sim.retired = true

    return undefined
  } finally {
    clearTimeout(timeout)
  }
}

/** The labels of the devices of `sim`'s organisation, `sim` aside, that are open and caught up. */
function readersOf(run: Run, sim: Sim): Set<string> {
  return new Set(
    run.sims
      .filter(
        (other) =>
          other !== sim && other.region === sim.region && !other.retired && other.rowComplete,
      )
      .map(({ label }) => label),
  )
}

/** Writes one note into the sim's organisation, as a row command, once its rows are caught up. */
async function write(run: Run, sim: Sim): Promise<void> {
  const rows = sim.rows

  if (sim.retired || rows === undefined || !sim.rowComplete) return

  const author = sim.account.identity.id
  const { id, seed } = await newRowId(replicaSchema, 'note', author)
  const text = `note ${sim.batch + 1} from ${sim.label} at ${new Date().toISOString()}`

  rowCommandOf(
    replicaSchema,
    noteCommands.create,
    { id, author, text },
    { peers: sim.peers, seed },
  ).match(
    (entry) => {
      sim.batch++
      run.book.commanded(
        sim.label,
        entry.cid,
        `note:${id}`,
        CREATED_VERSION,
        performance.now(),
        readersOf(run, sim),
      )
      sim.device?.rowCommand(rows, entry)
    },
    (error) => {
      run.counters.errors++
      console.error(`${sim.label}: ${error.code} ${error.message}`)
    },
  )
}

/** Writes a note after `delay` ms and again every `1000 / rate` ms while the run is writing. */
export function scheduleWrite(run: Run, sim: Sim, delay: number): void {
  sim.timer = setTimeout(() => {
    if (!run.writing || sim.retired) return

    void write(run, sim)
    scheduleWrite(run, sim, 1000 / run.args.rate)
  }, delay)
}

/** The indexes of `regions` in an order that takes the devices of each region in turn. */
function roundRobin(regions: readonly string[]): number[] {
  const rank = new Map<string, number>()
  const ranked = regions.map((region, index) => {
    const turn = rank.get(region) ?? 0

    rank.set(region, turn + 1)

    return { index, turn }
  })

  return ranked.sort((a, b) => a.turn - b.turn || a.index - b.index).map(({ index }) => index)
}

/** Brings a step's new accounts, organisations and devices up; writers spread over the regions. */
export async function addDevices(run: Run, step: Step): Promise<void> {
  const accounts = await signUp(run, step.add)
  const regions = await organise(run, accounts)
  const opened = await inParallel(accounts, (account, i) =>
    openSim(run, account, regions[i] ?? fail('no region'), run.attempted++),
  )
  const writers = roundRobin(regions).slice(0, Math.round(run.args.writers * step.add))

  for (const index of writers) {
    const sim = opened[index]

    if (sim) sim.writer = true
  }

  run.sims.push(...opened.filter((sim) => sim !== undefined))
}

/** The devices that are still open. */
export function liveSims(run: Run): Sim[] {
  return run.sims.filter((sim) => !sim.retired)
}

/** Closes every device of the run, cancelling its next write. */
export function closeDevices(run: Run): void {
  for (const sim of run.sims) {
    clearTimeout(sim.timer)
    sim.device?.close()
  }
}
