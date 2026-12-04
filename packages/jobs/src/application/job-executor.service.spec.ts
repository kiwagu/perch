import { errAsync, okAsync, ResultAsync } from 'neverthrow'
import { afterEach, describe, expect, it } from 'vitest'

import type { LocalDb } from '@workspace/data'
import { openTestDb } from '@workspace/data/testing'
import type { JobId } from '@workspace/ids'
import { createLogger } from '@workspace/logger'
import { type ManualClock, manualClock } from '@workspace/replica/testing'

import { SurrealJobStore } from '../adapters'
import jobKeysStatement from '../adapters/__fixtures__/job-keys.surql'
import jobRowStatement from '../adapters/__fixtures__/job-row.surql'
import insertRowsStatement from '../adapters/__fixtures__/job-rows-insert.surql'
import type { JobDraft } from '../domain/job-draft.rule'
import { jobIdFromKey } from '../domain/job-id.rule'

import {
  answering,
  DAILY,
  daily,
  failing,
  linking,
  succeeding,
  throwing,
} from './__fixtures__/handlers'
import { JobAgainNotRecurringException } from './job-again-not-recurring.exception'
import { JobExecutor } from './job-executor.service'
import { JobHandlers } from './job-handlers'
import type { ClaimedJob, JobStore } from './job-store.port'

const closers: Array<() => Promise<void>> = []

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()))
})

const NOW = new Date('2026-12-04T10:00:00Z')
const MINUTE = 60_000
const iso = (ms: number): string => new Date(ms).toISOString()
/**
 * Past a lease taken at a whole second: the database's index reads a datetime with no sub-second
 * part as passed only a whole second later, so the specs move the clock that far.
 */
const PAST_LEASE = 2 * MINUTE + 1_000

async function harness(
  handlers: JobHandlers,
  wrap: (store: JobStore, clock: ManualClock) => JobStore = (store) => store,
) {
  const db = (await openTestDb())._unsafeUnwrap()
  const clock = manualClock(NOW.getTime())
  const lines: string[] = []
  const log = createLogger('jobs-spec', {
    level: 'debug',
    format: 'json',
    destination: { write: (line) => lines.push(line) },
  })

  closers.push(db.close)

  const executor = new JobExecutor({
    store: wrap(new SurrealJobStore({ db }), clock),
    handlers,
    clock,
    log,
  })

  return { db, clock, lines, executor }
}

async function insert(db: LocalDb, rows: readonly Record<string, unknown>[]): Promise<void> {
  await db.db.query(insertRowsStatement, { rows })
}

/** A job's row as JSON, datetimes as ISO strings. */
async function read(db: LocalDb, id: JobId): Promise<unknown> {
  const [found] = await db.db.query<[unknown]>(jobRowStatement, { id })

  return found === undefined ? undefined : JSON.parse(JSON.stringify(found))
}

/** One due job of `kind` keyed `key`, with `payload`. */
const due = (key: string, kind: string, payload: Record<string, unknown> = {}) => ({
  id: jobIdFromKey(key),
  kind,
  payload,
  run_at: new Date(NOW.getTime() - MINUTE),
})

/** Claims the one due job and runs one attempt of it to its ending. */
async function runOnce(executor: JobExecutor): Promise<ClaimedJob> {
  const [job] = (await executor.claim(4))._unsafeUnwrap()

  if (job === undefined) {
    throw new Error('a job is due')
  }

  const outcome = await executor.attempt(job, new AbortController().signal)

  ;(await executor.end(job, outcome))._unsafeUnwrap()

  return job
}

const child = (key: string): JobDraft => ({
  id: jobIdFromKey(key),
  kind: 'test.child',
  payload: {},
  runAt: NOW,
  key,
})

describe('JobExecutor', () => {
  it('seeds one row per recurring kind at its next slot, however often it seeds', async () => {
    const handlers = new JobHandlers()
      .add(daily('test.daily', () => okAsync({})))
      .add(succeeding('test.once'))
    const { db, executor } = await harness(handlers)

    ;(await executor.seed())._unsafeUnwrap()
    ;(await executor.seed())._unsafeUnwrap()

    const [keys] = await db.db.query<[string[]]>(jobKeysStatement, { kind: 'test.daily' })

    expect(keys).toEqual(['recurring:test.daily'])
    expect(await read(db, jobIdFromKey('recurring:test.daily'))).toMatchObject({
      status: 'waiting',
      run_at: '2026-12-05T03:00:00.000Z',
      payload: {},
    })
  })

  it('runs a recurring job once for its missed slots, then re-arms it at the next slot', async () => {
    const runs: unknown[] = []
    const { db, clock, executor } = await harness(
      new JobHandlers().add(daily('test.daily', () => okAsync({}), runs)),
    )

    ;(await executor.seed())._unsafeUnwrap()
    await clock.advance(5 * 86_400_000)

    await runOnce(executor)

    expect(runs).toHaveLength(1)
    expect((await executor.claim(4))._unsafeUnwrap()).toEqual([])
    expect(await read(db, jobIdFromKey('recurring:test.daily'))).toMatchObject({
      status: 'waiting',
      run_at: '2026-12-10T03:00:00.000Z',
      failures: 0,
    })
  })

  it('ends a done job with its token fields cleared and its children inserted together', async () => {
    const { db, executor } = await harness(
      new JobHandlers().add(linking(() => okAsync({}), [child('c1')])),
    )

    await insert(db, [
      due('l1', 'test.link', { link: 'https://x.test/?token=secret', to: 'a@example.test' }),
    ])
    await runOnce(executor)

    expect(await read(db, jobIdFromKey('l1'))).toMatchObject({
      status: 'done',
      payload: { to: 'a@example.test' },
      finished_at: NOW.toISOString(),
    })
    expect(JSON.stringify(await read(db, jobIdFromKey('l1')))).not.toContain('secret')
    expect(await read(db, jobIdFromKey('c1'))).toMatchObject({ status: 'waiting' })
  })

  it('clears the token fields of a job that gives up too', async () => {
    const { db, executor } = await harness(
      new JobHandlers().add(linking(() => errAsync({ code: 'mail:LINK_LOST', terminal: true }))),
    )

    await insert(db, [
      due('l1', 'test.link', { link: 'https://x.test/?token=secret', to: 'a@example.test' }),
    ])
    await runOnce(executor)

    expect(await read(db, jobIdFromKey('l1'))).toMatchObject({
      status: 'gave-up',
      last_error: 'mail:LINK_LOST',
      payload: { to: 'a@example.test' },
    })
  })

  it("retries a failed job after the schedule's pause, counting one failure", async () => {
    const { db, executor } = await harness(new JobHandlers().add(failing('test.f')))

    await insert(db, [due('f1', 'test.f')])
    await runOnce(executor)

    expect(await read(db, jobIdFromKey('f1'))).toMatchObject({
      status: 'waiting',
      run_at: iso(NOW.getTime() + MINUTE),
      failures: 1,
      expiries: 0,
      last_error: 'test:FAILED',
    })
  })

  it('gives up on the sixth failure and logs the kind and the code, never the payload', async () => {
    const { db, clock, lines, executor } = await harness(new JobHandlers().add(failing('test.f')))

    await insert(db, [due('f1', 'test.f', { secret: 'do-not-log' })])

    for (const pause of [0, 1, 5, 30, 120, 120]) {
      await clock.advance(pause * MINUTE)
      await runOnce(executor)
    }

    expect(await read(db, jobIdFromKey('f1'))).toMatchObject({ status: 'gave-up', failures: 6 })
    expect(
      lines.some(
        (line) =>
          line.includes('"code":"test:FAILED"') &&
          line.includes('test.f') &&
          line.includes('gave up'),
      ),
    ).toBe(true)
    expect(lines.join('\n')).not.toContain('do-not-log')
  })

  it('gives up at once on a terminal failure', async () => {
    const { db, executor } = await harness(
      new JobHandlers().add(failing('test.f', 'test:NEVER', true)),
    )

    await insert(db, [due('f1', 'test.f')])
    await runOnce(executor)

    expect(await read(db, jobIdFromKey('f1'))).toMatchObject({
      status: 'gave-up',
      failures: 1,
      last_error: 'test:NEVER',
    })
  })

  it('gives up on a payload its kind refuses with jobs:PAYLOAD_INVALID', async () => {
    const { db, executor } = await harness(new JobHandlers().add(linking(() => okAsync({}))))

    await insert(db, [due('l1', 'test.link', { to: 'a@example.test' })])
    await runOnce(executor)

    expect(await read(db, jobIdFromKey('l1'))).toMatchObject({
      status: 'gave-up',
      last_error: 'jobs:PAYLOAD_INVALID',
    })
  })

  it('counts a handler that throws as one failure jobs:ATTEMPT_THREW', async () => {
    const { db, lines, executor } = await harness(new JobHandlers().add(throwing('test.t')))

    await insert(db, [due('t1', 'test.t')])
    await runOnce(executor)

    expect(await read(db, jobIdFromKey('t1'))).toMatchObject({
      status: 'waiting',
      failures: 1,
      last_error: 'jobs:ATTEMPT_THREW',
    })
    expect(
      lines.some((line) => line.includes('jobs:ATTEMPT_THREW') && line.includes('TypeError')),
    ).toBe(true)
  })

  it('takes back a lost job: one expiry, a minute later, no failure used', async () => {
    const { db, clock, executor } = await harness(new JobHandlers().add(succeeding('test.s')))

    await insert(db, [due('s1', 'test.s')])
    ;(await executor.claim(4))._unsafeUnwrap()
    await clock.advance(PAST_LEASE)

    expect((await executor.recover())._unsafeUnwrap()).toBe(1)
    expect(await read(db, jobIdFromKey('s1'))).toMatchObject({
      status: 'waiting',
      run_at: iso(clock.now() + MINUTE),
      failures: 0,
      expiries: 1,
    })
  })

  it('gives up on the tenth lost attempt with jobs:LEASE_EXPIRED, clearing its tokens', async () => {
    const { db, clock, executor } = await harness(new JobHandlers().add(linking(() => okAsync({}))))

    await insert(db, [
      due('l1', 'test.link', { link: 'https://x.test/?token=secret', to: 'a@example.test' }),
    ])

    for (let lost = 0; lost < 10; lost++) {
      ;(await executor.claim(4))._unsafeUnwrap()
      await clock.advance(PAST_LEASE)
      ;(await executor.recover())._unsafeUnwrap()
      await clock.advance(MINUTE)
    }

    expect(await read(db, jobIdFromKey('l1'))).toMatchObject({
      status: 'gave-up',
      expiries: 10,
      failures: 0,
      last_error: 'jobs:LEASE_EXPIRED',
      payload: { to: 'a@example.test' },
    })
  })

  it('re-arms a recurring job that gives up at its next slot with both counters reset', async () => {
    const { db, executor } = await harness(
      new JobHandlers().add(
        daily('test.daily', () => errAsync({ code: 'test:NEVER', terminal: true })),
      ),
    )

    await insert(db, [due('recurring:test.daily', 'test.daily')])
    await runOnce(executor)

    expect(await read(db, jobIdFromKey('recurring:test.daily'))).toMatchObject({
      status: 'waiting',
      run_at: '2026-12-05T03:00:00.000Z',
      failures: 0,
      expiries: 0,
      last_error: 'test:NEVER',
    })
  })

  it("changes nothing with a stale attempt's ending", async () => {
    const { db, clock, executor } = await harness(new JobHandlers().add(succeeding('test.s')))

    await insert(db, [due('s1', 'test.s')])

    const [stale] = (await executor.claim(4))._unsafeUnwrap()

    if (stale === undefined) {
      throw new Error('the job is claimed')
    }

    await clock.advance(PAST_LEASE)
    ;(await executor.recover())._unsafeUnwrap()

    const ended = await executor.end(stale, { kind: 'done', done: { children: [child('c1')] } })

    expect(ended._unsafeUnwrap()).toBe('fenced')
    expect(await read(db, jobIdFromKey('s1'))).toMatchObject({ status: 'waiting', expiries: 1 })
    expect(await read(db, jobIdFromKey('c1'))).toBeUndefined()
  })

  it('runs a recurring job again at once when it asks to', async () => {
    const { db, executor } = await harness(
      new JobHandlers().add(daily('test.daily', () => okAsync({ again: true }))),
    )

    await insert(db, [due('recurring:test.daily', 'test.daily')])
    await runOnce(executor)

    expect(await read(db, jobIdFromKey('recurring:test.daily'))).toMatchObject({
      status: 'waiting',
      run_at: NOW.toISOString(),
    })
  })

  it('refuses again from a kind that does not recur', async () => {
    const { db, executor } = await harness(
      new JobHandlers().add(answering('test.s', () => okAsync({ again: true }))),
    )

    await insert(db, [due('s1', 'test.s')])

    await expect(runOnce(executor)).rejects.toThrow(JobAgainNotRecurringException)
  })

  it('claims only the kinds it has handlers for', async () => {
    const { db, executor } = await harness(new JobHandlers().add(succeeding('test.s')))

    await insert(db, [due('s1', 'test.s'), due('o1', 'test.other')])

    const claimed = (await executor.claim(4))._unsafeUnwrap()

    expect(claimed.map((job) => job.kind)).toEqual(['test.s'])
    expect(DAILY.everyMs).toBe(86_400_000)
  })

  it('leaves to their leases the jobs a claim answered too late to run within the lease', async () => {
    const slowClaim = (store: JobStore, clock: ManualClock): JobStore => ({
      claim: (input) => new ResultAsync(clock.advance(31 * 1000).then(() => store.claim(input))),
      expired: (input) => store.expired(input),
      end: (ending) => store.end(ending),
      seed: (drafts) => store.seed(drafts),
      purge: (input) => store.purge(input),
      tablePresent: () => store.tablePresent(),
    })
    const { db, lines, executor } = await harness(
      new JobHandlers().add(succeeding('test.s')),
      slowClaim,
    )

    await insert(db, [due('s1', 'test.s')])

    expect((await executor.claim(4))._unsafeUnwrap()).toEqual([])
    expect(await read(db, jobIdFromKey('s1'))).toMatchObject({ status: 'running' })
    expect(lines.some((line) => line.includes('jobs:CLAIM_LATE'))).toBe(true)
  })
})
