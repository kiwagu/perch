import { okAsync, ResultAsync } from 'neverthrow'
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { LocalDb } from '@workspace/data'
import { remoteEngines } from '@workspace/data/engines/remote'
import { type JobHandler, JobHandlers, type JobPayload, jobIdFromKey } from '@workspace/jobs'
import { insertJobs, readJob } from '@workspace/jobs/testing'
import { createLogger } from '@workspace/logger'
import { type ManualClock, manualClock } from '@workspace/replica/testing'
import { z } from '@workspace/zod'

import defineUserStatement from '../__fixtures__/define-user.surql'
import {
  applyDirectorySchema,
  connectAsWorker,
  makeStand,
  removeStand,
  SPEC_DATABASE,
  SPEC_NAMESPACE,
  standUrl,
  WORKER_USER,
} from '../__fixtures__/stand-database'
import { tcpProxy } from '../__fixtures__/tcp-proxy'
import { Outbox } from '../mail/__fixtures__/outbox'

import { createWorkerRoot, type WorkerRoot, type WorkerRootOptions } from './root'

const NOW = new Date('2026-12-04T10:00:00Z')
const SECOND = 1_000
const MINUTE = 60 * SECOND

const roots: WorkerRoot[] = []
const open: LocalDb[] = []

beforeEach(makeStand)

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => root.close()))
  await Promise.all(open.splice(0).map((db) => db.close()))
})

afterAll(removeStand)

const anyPayload = z.looseObject({})

/** A kind that answers done, recording the jobs it ran. */
const counting = (runs: string[]): JobHandler<JobPayload> => ({
  kind: { name: 'test.count', payload: anyPayload },
  run: (_payload, { job }) => {
    runs.push(job.id)

    return okAsync({})
  },
})

/** A kind whose attempts never answer and ignore their signal. */
const hanging: JobHandler<JobPayload> = {
  kind: { name: 'test.count', payload: anyPayload },
  run: () => ResultAsync.fromSafePromise(new Promise<never>(() => undefined)),
}

async function worker(clock: ManualClock, handlers?: JobHandlers, url = standUrl()) {
  const lines: string[] = []
  const log = createLogger('worker-spec', {
    level: 'debug',
    format: 'json',
    destination: { write: (line) => lines.push(line) },
  })
  const options: WorkerRootOptions = {
    engines: remoteEngines(),
    url,
    credentials: WORKER_USER,
    namespace: SPEC_NAMESPACE,
    database: SPEC_DATABASE,
    mail: new Outbox(),
    clock,
    log,
    ...(handlers === undefined ? {} : { handlers: () => handlers }),
  }
  const root = (await createWorkerRoot(options))._unsafeUnwrap()

  roots.push(root)

  return { root, lines }
}

/**
 * Waits until `check` holds, moving the clock by `step` each round while the server answers, for
 * `seconds` of real time at most.
 */
async function until(
  clock: ManualClock,
  check: () => boolean | Promise<boolean>,
  step = 0,
  seconds = 6,
): Promise<void> {
  const deadline = Date.now() + seconds * 1000

  while (Date.now() < deadline) {
    if (await check()) {
      return
    }

    await clock.advance(step)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }

  throw new Error(`the condition did not hold within ${seconds} seconds`)
}

const jobRow = z.looseObject({ status: z.string(), failures: z.number(), expiries: z.number() })

async function schema(): Promise<LocalDb> {
  const db = await applyDirectorySchema()

  open.push(db)

  return db
}

describe('the worker on the stand', () => {
  it("signs in as the worker's database user, which may not define a user", async () => {
    await schema()

    const { root } = await worker(manualClock(NOW.getTime()))
    const db = await connectAsWorker()

    open.push(db)

    expect(await root.start()).toBe('ready')
    await expect(db.db.query(defineUserStatement)).rejects.toThrow(/permissions/i)
  })

  it('waits on an empty database with jobs:SCHEMA_PENDING until the schema is there', async () => {
    const clock = manualClock(NOW.getTime())
    const { root, lines } = await worker(clock)
    const started = root.start()
    const pending = () => lines.filter((line) => line.includes('jobs:SCHEMA_PENDING')).length

    await until(clock, () => pending() >= 1)
    await clock.advance(5 * SECOND)
    await until(clock, () => pending() >= 2)

    expect(lines.some((line) => line.includes('worker ready'))).toBe(false)

    const db = await schema()

    await clock.advance(5 * SECOND)

    expect(await started).toBe('ready')
    expect(lines.some((line) => line.includes('worker ready'))).toBe(true)
    expect(await readJob(db, jobIdFromKey('recurring:jobs.purge'))).toMatchObject({
      status: 'waiting',
      run_at: '2026-12-05T03:00:00.000Z',
    })
  })

  it('starts on an initialized database with no gateway running', async () => {
    await schema()

    const { root, lines } = await worker(manualClock(NOW.getTime()))

    expect(await root.start()).toBe('ready')
    expect(lines.some((line) => line.includes('jobs:SCHEMA_PENDING'))).toBe(false)
  })

  it('runs every job once with two workers side by side', async () => {
    const db = await schema()
    const clock = manualClock(NOW.getTime())
    const runs: string[] = []
    const handlers = new JobHandlers().add(counting(runs))
    const first = await worker(clock, handlers)
    const second = await worker(clock, handlers)
    const keys = Array.from({ length: 40 }, (_, n) => `count-${n}`)

    await insertJobs(
      db,
      keys.map((key) => ({
        id: jobIdFromKey(key),
        kind: 'test.count',
        run_at: new Date(NOW.getTime() - MINUTE),
      })),
    )
    await Promise.all([first.root.start(), second.root.start()])
    await until(clock, () => runs.length >= 40, 5 * SECOND)

    expect([...runs].sort()).toEqual(keys.map(jobIdFromKey).sort())
  })

  it('leaves a job a stopped worker held to the next one, through its lease, as one expiry', async () => {
    const db = await schema()
    const clock = manualClock(NOW.getTime())
    const runs: string[] = []
    const first = await worker(clock, new JobHandlers().add(hanging))

    await insertJobs(db, [
      { id: jobIdFromKey('held'), kind: 'test.count', run_at: new Date(NOW.getTime() - MINUTE) },
    ])
    await first.root.start()
    await until(
      clock,
      async () => jobRow.parse(await readJob(db, jobIdFromKey('held'))).status === 'running',
    )

    const closed = first.root.close()

    await clock.advance(10 * SECOND)
    await closed

    const second = await worker(clock, new JobHandlers().add(counting(runs)))

    await clock.advance(2 * MINUTE + SECOND)
    await second.root.start()
    // Its first poll, just past the two-minute lease, takes the job back: one expiry, a minute's wait.
    await until(
      clock,
      async () => jobRow.parse(await readJob(db, jobIdFromKey('held'))).expiries === 1,
    )

    expect(runs).toEqual([])

    await clock.advance(MINUTE + 5 * SECOND)
    await until(clock, () => runs.length === 1, 5 * SECOND)

    await until(
      clock,
      async () => jobRow.parse(await readJob(db, jobIdFromKey('held'))).status === 'done',
    )
    expect(jobRow.parse(await readJob(db, jobIdFromKey('held')))).toMatchObject({
      failures: 0,
      expiries: 1,
    })
  })

  it('runs a due job after a database outage longer than the driver retries by default', async () => {
    const db = await schema()
    const clock = manualClock(NOW.getTime())
    const runs: string[] = []
    const stand = new URL(process.env['SURREAL_URL'] ?? '')
    const proxy = tcpProxy({ hostname: stand.hostname, port: Number(stand.port) })
    const { root } = await worker(clock, new JobHandlers().add(counting(runs)), proxy.url)

    expect(await root.start()).toBe('ready')

    // By default the driver gives up for good after five attempts, waiting 2, 4, 8, 16 and 32
    // seconds before them: an outage of more than about a minute outlasts them.
    proxy.down()
    await new Promise((resolve) => setTimeout(resolve, 70_000))
    proxy.up()
    await insertJobs(db, [
      { id: jobIdFromKey('after'), kind: 'test.count', run_at: new Date(NOW.getTime() - MINUTE) },
    ])
    await until(clock, () => runs.length === 1, 5 * SECOND, 30)
  }, 150_000)
})
