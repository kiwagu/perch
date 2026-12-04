import { afterEach, describe, expect, it } from 'vitest'

import { connectLocalDb, type LocalDb } from '@workspace/data'
import { nodeEngines } from '@workspace/data/engines/node'
import { openTestDb } from '@workspace/data/testing'
import type { JobId } from '@workspace/ids'

import type { JobDraft } from '../domain/job-draft.rule'
import { jobIdFromKey } from '../domain/job-id.rule'

import jobKeysStatement from './__fixtures__/job-keys.surql'
import jobRowStatement from './__fixtures__/job-row.surql'
import insertRowsStatement from './__fixtures__/job-rows-insert.surql'
import { SurrealJobStore } from './surreal-job-store'

const closers: Array<() => Promise<void>> = []

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()))
})

const NOW = new Date('2026-12-04T10:00:00Z')
const at = (seconds: number): Date => new Date(NOW.getTime() + seconds * 1000)
const LEASE = at(120)

interface Row {
  readonly id: JobId
  readonly kind: string
  readonly run_at: Date
  readonly status?: string
  readonly payload?: Record<string, unknown>
  readonly key?: string
  readonly generation?: string
  readonly lease_until?: Date
  readonly finished_at?: Date
}

const row = (key: string, kind: string, runAt: Date, rest: Partial<Row> = {}): Row => ({
  id: jobIdFromKey(key),
  kind,
  run_at: runAt,
  ...rest,
})

async function harness(rows: readonly Row[] = []) {
  const db = (await openTestDb())._unsafeUnwrap()

  closers.push(db.close)
  await db.db.query(insertRowsStatement, { rows })

  return { db, store: new SurrealJobStore({ db }) }
}

/** A job's row as JSON: the driver's datetimes read as ISO strings (`iso`). */
async function read(db: LocalDb, id: JobId): Promise<unknown> {
  const [found] = await db.db.query<[unknown]>(jobRowStatement, { id })

  return found === undefined ? undefined : JSON.parse(JSON.stringify(found))
}

const iso = (date: Date): string => date.toISOString()

async function keysOf(db: LocalDb, kind: string): Promise<unknown[]> {
  const [keys] = await db.db.query<[unknown[]]>(jobKeysStatement, { kind })

  return keys
}

const child = (key: string): JobDraft => ({
  id: jobIdFromKey(key),
  kind: 'test.child',
  payload: { key },
  runAt: NOW,
  key,
})

const done = { status: 'done', finishedAt: NOW, failures: 0, expiries: 0 } as const

describe('SurrealJobStore', () => {
  it('claims the due waiting jobs of the given kinds, the earliest due first, at most limit', async () => {
    const { db, store } = await harness([
      row('a3', 'test.a', at(-10)),
      row('a1', 'test.a', at(-50)),
      row('a2', 'test.a', at(-30)),
      row('a4', 'test.a', at(-5)),
    ])
    const claimed = (
      await store.claim({ kinds: ['test.a'], limit: 3, now: NOW, leaseUntil: LEASE })
    )._unsafeUnwrap()

    expect(claimed.map((job) => job.id)).toEqual(['a1', 'a2', 'a3'].map(jobIdFromKey))
    expect(new Set(claimed.map((job) => job.generation)).size).toBe(3)
    expect(await read(db, jobIdFromKey('a1'))).toMatchObject({
      status: 'running',
      lease_until: iso(LEASE),
      generation: claimed[0]?.generation,
    })
    expect(await read(db, jobIdFromKey('a4'))).toMatchObject({ status: 'waiting' })
  })

  it('leaves jobs of other kinds, future jobs and jobs not waiting', async () => {
    const { store } = await harness([
      row('a1', 'test.a', at(-10)),
      row('b1', 'test.b', at(-10)),
      row('a2', 'test.a', at(10)),
      row('a3', 'test.a', at(-10), { status: 'done', finished_at: at(-5) }),
    ])
    const claimed = (
      await store.claim({ kinds: ['test.a'], limit: 10, now: NOW, leaseUntil: LEASE })
    )._unsafeUnwrap()

    expect(claimed.map((job) => job.id)).toEqual([jobIdFromKey('a1')])
    expect(claimed[0]).toMatchObject({ kind: 'test.a', payload: {}, failures: 0, expiries: 0 })
  })

  it('ends a job under its generation and inserts its children once', async () => {
    const { db, store } = await harness([row('p1', 'test.a', at(-10)), row('p2', 'test.a', at(-9))])
    const [first, second] = (
      await store.claim({ kinds: ['test.a'], limit: 2, now: NOW, leaseUntil: LEASE })
    )._unsafeUnwrap()

    if (first === undefined || second === undefined) {
      throw new Error('both jobs are claimed')
    }

    const ended = await store.end({
      id: first.id,
      generation: first.generation,
      next: done,
      children: [child('c1')],
    })
    const again = await store.end({
      id: second.id,
      generation: second.generation,
      next: done,
      children: [child('c1'), child('c2')],
    })

    expect(ended._unsafeUnwrap()).toBe('ended')
    expect(again._unsafeUnwrap()).toBe('ended')
    expect(await read(db, first.id)).toMatchObject({
      status: 'done',
      finished_at: iso(NOW),
    })
    expect(await read(db, first.id)).not.toHaveProperty('generation')
    expect(await read(db, first.id)).not.toHaveProperty('lease_until')
    expect((await keysOf(db, 'test.child')).sort()).toEqual(['c1', 'c2'])
    expect(await read(db, jobIdFromKey('c1'))).toMatchObject({
      status: 'waiting',
      run_at: iso(NOW),
      payload: { key: 'c1' },
    })
  })

  it('fences an ending under a stale generation: the job, its payload and the children stay', async () => {
    const { db, store } = await harness([row('p1', 'test.a', at(-10), { payload: { n: 1 } })])
    const [job] = (
      await store.claim({ kinds: ['test.a'], limit: 1, now: NOW, leaseUntil: LEASE })
    )._unsafeUnwrap()

    if (job === undefined) {
      throw new Error('the job is claimed')
    }

    const ended = await store.end({
      id: job.id,
      generation: 'another-generation',
      next: done,
      payload: { n: 2 },
      children: [child('c1')],
    })

    expect(ended._unsafeUnwrap()).toBe('fenced')
    expect(await read(db, job.id)).toMatchObject({
      status: 'running',
      generation: job.generation,
      payload: { n: 1 },
    })
    expect(await keysOf(db, 'test.child')).toEqual([])
  })

  it('fences the ending of a job that is gone', async () => {
    const { store } = await harness()
    const ended = await store.end({
      id: jobIdFromKey('gone'),
      generation: 'g',
      next: done,
      children: [],
    })

    expect(ended._unsafeUnwrap()).toBe('fenced')
  })

  it('sets a job waiting again with its counters and replaces its payload when given', async () => {
    const { db, store } = await harness([row('p1', 'test.a', at(-10), { payload: { n: 1 } })])
    const [job] = (
      await store.claim({ kinds: ['test.a'], limit: 1, now: NOW, leaseUntil: LEASE })
    )._unsafeUnwrap()

    if (job === undefined) {
      throw new Error('the job is claimed')
    }

    const ended = await store.end({
      id: job.id,
      generation: job.generation,
      next: { status: 'waiting', runAt: at(60), failures: 1, expiries: 2, lastError: 'x:Y' },
      payload: { n: 2 },
      children: [],
    })

    expect(ended._unsafeUnwrap()).toBe('ended')

    expect(await read(db, job.id)).toMatchObject({
      status: 'waiting',
      run_at: iso(at(60)),
      failures: 1,
      expiries: 2,
      last_error: 'x:Y',
      payload: { n: 2 },
    })
    expect(await read(db, job.id)).not.toHaveProperty('generation')
    expect(await read(db, job.id)).not.toHaveProperty('finished_at')
  })

  it('seeds a row per key once, however often it seeds', async () => {
    const { db, store } = await harness()

    expect((await store.seed([child('r1'), child('r2')])).isOk()).toBe(true)
    expect((await store.seed([child('r1')])).isOk()).toBe(true)

    expect((await keysOf(db, 'test.child')).sort()).toEqual(['r1', 'r2'])
  })

  it('lists the running jobs of the given kinds whose lease passed, with their payload', async () => {
    const { store } = await harness([
      row('lost', 'test.a', at(-300), {
        status: 'running',
        generation: 'g1',
        lease_until: at(-1),
        payload: { n: 1 },
      }),
      row('held', 'test.a', at(-300), { status: 'running', generation: 'g2', lease_until: at(60) }),
      row('other', 'test.b', at(-300), {
        status: 'running',
        generation: 'g3',
        lease_until: at(-1),
      }),
      row('wait', 'test.a', at(-300)),
    ])
    const expired = (
      await store.expired({ kinds: ['test.a'], now: NOW, limit: 10 })
    )._unsafeUnwrap()

    expect(expired).toEqual([
      {
        id: jobIdFromKey('lost'),
        kind: 'test.a',
        payload: { n: 1 },
        generation: 'g1',
        failures: 0,
        expiries: 0,
      },
    ])
  })

  it('purges the finished jobs of a status before the cut, and counts them', async () => {
    const { db, store } = await harness([
      row('old1', 'test.a', at(-900), { status: 'done', finished_at: at(-600) }),
      row('old2', 'test.a', at(-900), { status: 'done', finished_at: at(-500) }),
      row('young', 'test.a', at(-900), { status: 'done', finished_at: at(-10) }),
      row('gave', 'test.a', at(-900), { status: 'gave-up', finished_at: at(-600) }),
      row('wait', 'test.a', at(-900)),
    ])
    const purged = (
      await store.purge({ status: 'done', before: at(-100), limit: 10 })
    )._unsafeUnwrap()

    expect(purged).toBe(2)
    expect(await read(db, jobIdFromKey('old1'))).toBeUndefined()
    expect(await read(db, jobIdFromKey('young'))).toBeDefined()
    expect(await read(db, jobIdFromKey('gave'))).toBeDefined()
    expect(await read(db, jobIdFromKey('wait'))).toBeDefined()
  })

  it('purges at most limit jobs at a time', async () => {
    const { store } = await harness(
      ['o1', 'o2', 'o3'].map((key) =>
        row(key, 'test.a', at(-900), { status: 'gave-up', finished_at: at(-600) }),
      ),
    )

    expect((await store.purge({ status: 'gave-up', before: NOW, limit: 2 }))._unsafeUnwrap()).toBe(
      2,
    )
    expect((await store.purge({ status: 'gave-up', before: NOW, limit: 2 }))._unsafeUnwrap()).toBe(
      1,
    )
  })

  it('finds the job table only where the schema made it', async () => {
    const { store } = await harness()
    const bare = (
      await connectLocalDb({
        engines: nodeEngines(),
        url: 'mem://',
        namespace: 'app',
        database: 'app',
      })
    )._unsafeUnwrap()

    closers.push(bare.close)

    expect((await store.tablePresent())._unsafeUnwrap()).toBe(true)
    expect((await new SurrealJobStore({ db: bare }).tablePresent())._unsafeUnwrap()).toBe(false)
  })
})
