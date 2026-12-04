import { afterEach, describe, expect, it } from 'vitest'

import type { LocalDb } from '@workspace/data'
import { openTestDb } from '@workspace/data/testing'
import { JobExecutor, JobHandlers, jobIdFromKey } from '@workspace/jobs'
import { SurrealJobStore } from '@workspace/jobs/adapters'
import { insertJobs, readJob } from '@workspace/jobs/testing'
import { createLogger } from '@workspace/logger'
import { type ManualClock, manualClock } from '@workspace/replica/testing'
import { z } from '@workspace/zod'

import { abortable, quick, stuck } from './__fixtures__/handlers'
import { ExecutorLoop } from './loop'

const NOW = new Date('2026-12-04T10:00:00Z')
const SECOND = 1_000
const MINUTE = 60 * SECOND

const loops: ExecutorLoop[] = []
const closers: Array<() => Promise<void>> = []

afterEach(async () => {
  for (const loop of loops.splice(0)) {
    void loop.stop()
  }

  await Promise.all(closers.splice(0).map((close) => close()))
})

async function harness(handlers: JobHandlers, db?: LocalDb, clock?: ManualClock) {
  const local = db ?? (await openTestDb())._unsafeUnwrap()
  const time = clock ?? manualClock(NOW.getTime())
  const lines: string[] = []
  const log = createLogger('worker-spec', {
    level: 'debug',
    format: 'json',
    destination: { write: (line) => lines.push(line) },
  })
  const executor = new JobExecutor({
    store: new SurrealJobStore({ db: local }),
    handlers,
    clock: time,
    log,
  })
  const loop = new ExecutorLoop({ executor, clock: time, log })

  if (db === undefined) {
    closers.push(local.close)
  }

  loops.push(loop)

  return { db: local, clock: time, lines, loop }
}

/** Jobs of `kind` due a minute ago, keyed `<kind>-<n>`. */
const due = (kind: string, count = 1) =>
  Array.from({ length: count }, (_, n) => ({
    id: jobIdFromKey(`${kind}-${n}`),
    kind,
    run_at: new Date(NOW.getTime() - MINUTE),
  }))

/**
 * Waits until `check` holds, moving the clock by nothing in between so that what it scheduled to
 * run at once runs, while the database answers in real time.
 */
async function until(clock: ManualClock, check: () => boolean | Promise<boolean>): Promise<void> {
  for (let round = 0; round < 400; round++) {
    if (await check()) {
      return
    }

    await clock.advance(0)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }

  throw new Error('the condition did not hold within two seconds')
}

/** What the specs read of a job's row. */
const jobRow = z.looseObject({
  status: z.string(),
  failures: z.number(),
  expiries: z.number(),
  last_error: z.string().optional(),
})

const rowOf = async (db: LocalDb, key: string) => jobRow.parse(await readJob(db, jobIdFromKey(key)))

describe('ExecutorLoop', () => {
  it('runs a due job and ends it within one poll', async () => {
    const { db, clock, loop } = await harness(new JobHandlers().add(quick('test.quick')))

    await insertJobs(db, due('test.quick'))
    loop.start()

    await until(clock, async () => (await rowOf(db, 'test.quick-0')).status === 'done')
  })

  it('cuts an attempt at a minute as one failure, and its late answer writes nothing', async () => {
    const slow = stuck('test.stuck')
    const { db, clock, loop } = await harness(new JobHandlers().add(slow.handler))

    await insertJobs(db, due('test.stuck'))
    loop.start()
    await until(clock, () => loop.running() === 1)
    await clock.advance(MINUTE)
    await until(clock, async () => (await rowOf(db, 'test.stuck-0')).failures === 1)
    slow.release()
    await until(clock, () => loop.running() === 0)

    expect(await rowOf(db, 'test.stuck-0')).toMatchObject({
      status: 'waiting',
      failures: 1,
      last_error: 'jobs:ATTEMPT_TIMEOUT',
    })
  })

  it('keeps the slot of an attempt that cannot abort until it answers', async () => {
    const slow = stuck('test.stuck')
    const { db, clock, loop } = await harness(new JobHandlers().add(slow.handler))

    await insertJobs(db, due('test.stuck'))
    loop.start()
    await until(clock, () => loop.running() === 1)
    await clock.advance(MINUTE)
    await until(clock, async () => (await rowOf(db, 'test.stuck-0')).failures === 1)

    expect(loop.running()).toBe(1)

    slow.release()
    await until(clock, () => loop.running() === 0)
  })

  it('abandons an attempt two minutes after its cut, freeing its slot, with jobs:ATTEMPT_HUNG', async () => {
    const slow = stuck('test.stuck')
    const { db, clock, lines, loop } = await harness(new JobHandlers().add(slow.handler))

    await insertJobs(db, due('test.stuck'))
    loop.start()
    await until(clock, () => loop.running() === 1)
    await clock.advance(MINUTE)
    await until(clock, async () => (await rowOf(db, 'test.stuck-0')).failures === 1)
    await clock.advance(2 * MINUTE)
    await until(clock, () => loop.abandoned() === 1)

    expect(loop.running()).toBe(0)
    expect(lines.some((line) => line.includes('jobs:ATTEMPT_HUNG'))).toBe(true)

    slow.release()
    await until(clock, () => loop.abandoned() === 0)
  })

  it('runs at most four attempts at once', async () => {
    const slow = stuck('test.stuck')
    const { db, clock, loop } = await harness(new JobHandlers().add(slow.handler))

    await insertJobs(db, due('test.stuck', 6))
    loop.start()
    await until(clock, () => loop.running() === 4)
    await clock.advance(5 * SECOND)
    await until(clock, () => slow.state.runs === 4)

    expect(loop.running()).toBe(4)

    slow.release()
    await until(clock, () => slow.state.runs === 6)
    slow.release()
    await until(clock, () => loop.running() === 0)
  })

  it('claims nothing with four hung attempts, logging jobs:STALLED, until one answers', async () => {
    const slow = stuck('test.stuck')
    const { db, clock, lines, loop } = await harness(
      new JobHandlers().add(slow.handler).add(quick('test.quick')),
    )

    await insertJobs(db, due('test.stuck', 4))
    loop.start()
    await until(clock, () => loop.running() === 4)
    await clock.advance(MINUTE)
    await clock.advance(2 * MINUTE)
    await until(clock, () => loop.abandoned() === 4)
    await insertJobs(db, due('test.quick'))
    await clock.advance(5 * SECOND)
    await until(clock, () => lines.some((line) => line.includes('jobs:STALLED')))

    expect((await rowOf(db, 'test.quick-0')).status).toBe('waiting')

    slow.release(1)
    await until(clock, () => loop.abandoned() === 3)
    await clock.advance(5 * SECOND)
    await until(clock, async () => (await rowOf(db, 'test.quick-0')).status === 'done')
    slow.release()
  })

  it('stops: aborts the running attempts, keeps what finished, waits ten seconds at most, then writes nothing', async () => {
    const slow = stuck('test.stuck')
    const { db, clock, loop } = await harness(
      new JobHandlers()
        .add(slow.handler)
        .add(abortable('test.done', 'done'))
        .add(abortable('test.failed', 'failed')),
    )

    await insertJobs(db, [...due('test.stuck'), ...due('test.done'), ...due('test.failed')])
    loop.start()
    await until(clock, () => loop.running() === 3)

    const stopped = loop.stop()

    await until(clock, async () => (await rowOf(db, 'test.done-0')).status === 'done')
    await clock.advance(10 * SECOND)
    await stopped
    slow.release()
    await new Promise((resolve) => setTimeout(resolve, 50))

    expect(await rowOf(db, 'test.failed-0')).toMatchObject({ status: 'running', failures: 0 })
    expect(await rowOf(db, 'test.stuck-0')).toMatchObject({ status: 'running', failures: 0 })
  })

  it('leaves a job its stop dropped to the next worker, which runs it after the lease with one expiry', async () => {
    const slow = stuck('test.flaky')
    const first = await harness(new JobHandlers().add(slow.handler))

    await insertJobs(first.db, due('test.flaky'))
    first.loop.start()
    await until(first.clock, () => first.loop.running() === 1)

    const stopped = first.loop.stop()

    await first.clock.advance(10 * SECOND)
    await stopped

    const second = await harness(new JobHandlers().add(quick('test.flaky')), first.db, first.clock)

    await first.clock.advance(2 * MINUTE)
    second.loop.start()
    await until(first.clock, async () => (await rowOf(first.db, 'test.flaky-0')).expiries === 1)
    await first.clock.advance(MINUTE + 5 * SECOND)
    await until(first.clock, async () => (await rowOf(first.db, 'test.flaky-0')).status === 'done')

    expect(await rowOf(first.db, 'test.flaky-0')).toMatchObject({ failures: 0, expiries: 1 })
    slow.release()
  })
})
