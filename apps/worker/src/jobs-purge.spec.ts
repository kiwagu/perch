import { afterEach, describe, expect, it } from 'vitest'

import { openTestDb } from '@workspace/data/testing'
import { jobIdFromKey } from '@workspace/jobs'
import { SurrealJobStore } from '@workspace/jobs/adapters'
import { insertJobs, type JobRow, readJob } from '@workspace/jobs/testing'
import { manualClock } from '@workspace/replica/testing'

import { jobsPurge } from './jobs-purge'

const closers: Array<() => Promise<void>> = []

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()))
})

const NOW = new Date('2026-12-04T10:00:00Z')
const DAY = 86_400_000
const ago = (ms: number): Date => new Date(NOW.getTime() - ms)

async function harness(rows: readonly JobRow[]) {
  const db = (await openTestDb())._unsafeUnwrap()

  closers.push(db.close)
  await insertJobs(db, rows)

  const handler = jobsPurge({
    store: new SurrealJobStore({ db }),
    clock: manualClock(NOW.getTime()),
  })
  const run = (signal = new AbortController().signal) =>
    handler.run(
      {},
      { signal, job: { id: jobIdFromKey('recurring:jobs.purge'), failures: 0, expiries: 0 } },
    )

  return { db, handler, run }
}

const finished = (key: string, status: 'done' | 'gave-up', age: number): JobRow => ({
  id: jobIdFromKey(key),
  kind: 'test.a',
  run_at: ago(age),
  status,
  finished_at: ago(age),
})

describe('jobsPurge', () => {
  it('is the daily recurring kind jobs.purge, at 03:00 UTC', async () => {
    const { handler } = await harness([])

    expect(handler.kind.name).toBe('jobs.purge')
    expect(handler.recurring).toEqual({ everyMs: DAY, offsetMs: 3 * 3_600_000 })
  })

  it('deletes done and given-up jobs that finished more than fourteen days ago, and keeps the rest', async () => {
    const { db, run } = await harness([
      finished('old-done', 'done', 15 * DAY),
      finished('old-gave', 'gave-up', 20 * DAY),
      finished('young-done', 'done', 13 * DAY),
      { id: jobIdFromKey('waiting'), kind: 'test.a', run_at: ago(30 * DAY) },
    ])
    const done = (await run())._unsafeUnwrap()

    expect(done).toEqual({})
    expect(await readJob(db, jobIdFromKey('old-done'))).toBeUndefined()
    expect(await readJob(db, jobIdFromKey('old-gave'))).toBeUndefined()
    expect(await readJob(db, jobIdFromKey('young-done'))).toBeDefined()
    expect(await readJob(db, jobIdFromKey('waiting'))).toBeDefined()
  })

  it('leaves the recurring rows', async () => {
    const { db, run } = await harness([
      {
        id: jobIdFromKey('recurring:jobs.purge'),
        kind: 'jobs.purge',
        key: 'recurring:jobs.purge',
        run_at: ago(30 * DAY),
        status: 'running',
        generation: 'g',
        lease_until: ago(-60_000),
      },
    ])

    ;(await run())._unsafeUnwrap()

    expect(await readJob(db, jobIdFromKey('recurring:jobs.purge'))).toBeDefined()
  })

  it('re-arms the purge at once when one attempt could not delete the whole backlog', async () => {
    const { run } = await harness(
      Array.from({ length: 21_000 }, (_, n) => finished(`b${n}`, 'done', 15 * DAY)),
    )

    expect((await run())._unsafeUnwrap()).toEqual({ again: true })
    expect((await run())._unsafeUnwrap()).toEqual({})
  }, 120_000)

  it('stops before a batch once its signal aborted', async () => {
    const { db, run } = await harness([finished('old', 'done', 15 * DAY)])
    const controller = new AbortController()

    controller.abort('cut')

    expect((await run(controller.signal)).isErr()).toBe(true)
    expect(await readJob(db, jobIdFromKey('old'))).toBeDefined()
  })
})
