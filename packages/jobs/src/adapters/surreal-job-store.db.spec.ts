import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { LocalDb } from '@workspace/data'
import type { JobId } from '@workspace/ids'

import type { JobDraft } from '../domain/job-draft.rule'
import { jobIdFromKey } from '../domain/job-id.rule'

import defineUserStatement from './__fixtures__/define-user.surql'
import explainClaimStatement from './__fixtures__/explain-claim.surql'
import explainExpiredStatement from './__fixtures__/explain-expired.surql'
import explainPurgeStatement from './__fixtures__/explain-purge.surql'
import jobKeysStatement from './__fixtures__/job-keys.surql'
import insertRowsStatement from './__fixtures__/job-rows-insert.surql'
import { connectAsWorker, openStand, removeStand } from './__fixtures__/stand'
import { SurrealJobStore } from './surreal-job-store'

const NOW = new Date('2026-12-04T10:00:00Z')
const at = (seconds: number): Date => new Date(NOW.getTime() + seconds * 1000)
const LEASE = at(120)

const open: LocalDb[] = []

beforeEach(async () => {
  open.push(await openStand())
})

afterEach(async () => {
  await Promise.all(open.splice(0).map((db) => db.close()))
})

afterAll(removeStand)

async function asWorker(): Promise<{ db: LocalDb; store: SurrealJobStore }> {
  const db = await connectAsWorker()

  open.push(db)

  return { db, store: new SurrealJobStore({ db }) }
}

interface Row {
  readonly id: JobId
  readonly kind: string
  readonly run_at: Date
  readonly status?: string
  readonly generation?: string
  readonly lease_until?: Date
  readonly finished_at?: Date
}

/** Inserts `rows` a hundred at a time, the size the server takes fastest. */
async function insert(db: LocalDb, rows: readonly Row[]): Promise<void> {
  for (let start = 0; start < rows.length; start += 100) {
    await db.db.query(insertRowsStatement, { rows: rows.slice(start, start + 100) })
  }
}

const due = (key: string): Row => ({ id: jobIdFromKey(key), kind: 'test.a', run_at: at(-60) })

/** A thousandth of the jobs waiting due, as many running with half their leases passed, the rest
 * finished over twenty days, a tenth of them given up. */
function mixed(count: number): Row[] {
  return Array.from({ length: count }, (_, index) => {
    const base = { id: jobIdFromKey(`m${index}`), kind: 'test.a' }
    const pick = index % 1000

    if (pick < 1) {
      return { ...base, run_at: at(-60) }
    }

    if (pick < 2) {
      return {
        ...base,
        run_at: at(-300),
        status: 'running',
        generation: `g${index}`,
        lease_until: at(index % 2 === 0 ? -60 : 60),
      }
    }

    const finished = at(-((index * 7_919) % (20 * 86_400)))

    return {
      ...base,
      run_at: finished,
      status: pick < 100 ? 'gave-up' : 'done',
      finished_at: finished,
    }
  })
}

const child = (key: string): JobDraft => ({
  id: jobIdFromKey(key),
  kind: 'test.child',
  payload: {},
  runAt: NOW,
  key,
})

const done = { status: 'done', finishedAt: NOW, failures: 0, expiries: 0 } as const

describe('SurrealJobStore on the stand', () => {
  it("runs as the worker's database user, which may not define a user", async () => {
    const { db, store } = await asWorker()

    await insert(db, [due('a1')])

    const [job] = (
      await store.claim({ kinds: ['test.a'], limit: 1, now: NOW, leaseUntil: LEASE })
    )._unsafeUnwrap()

    expect(job?.id).toBe(jobIdFromKey('a1'))
    expect(
      (
        await store.end({
          id: jobIdFromKey('a1'),
          generation: job?.generation ?? '',
          next: done,
          children: [],
        })
      )._unsafeUnwrap(),
    ).toBe('ended')
    expect((await store.purge({ status: 'done', before: at(1), limit: 10 }))._unsafeUnwrap()).toBe(
      1,
    )
    expect((await store.tablePresent())._unsafeUnwrap()).toBe(true)
    await expect(db.db.query(defineUserStatement)).rejects.toThrow(/permissions/i)
  })

  it('reads due, lost and finished jobs through their indexes, with no sort', async () => {
    const { db } = await asWorker()

    await insert(db, mixed(10_000))

    const reads: ReadonlyArray<{
      statement: string
      vars: Record<string, unknown>
      index: string
    }> = [
      {
        statement: explainClaimStatement,
        vars: { now: NOW, kinds: ['test.a'], limit: 4 },
        index: 'job_status_run_at',
      },
      {
        statement: explainExpiredStatement,
        vars: { now: NOW, limit: 100 },
        index: 'job_status_lease_until',
      },
      {
        statement: explainPurgeStatement,
        vars: { status: 'done', before: at(-14 * 86_400), limit: 1000 },
        index: 'job_status_finished_at',
      },
    ]
    const plans = await Promise.all(
      reads.map(async ({ statement, vars, index }) => {
        const [plan] = await db.db.query<[unknown]>(statement, vars)

        return { index, plan: JSON.stringify(plan) }
      }),
    )

    for (const { index, plan } of plans) {
      expect(plan).toContain('"operator":"IndexScan"')
      expect(plan).toContain(`"index":"${index}"`)
      expect(plan).not.toMatch(/Sort/)
    }
  })

  it('never claims a job twice when two connections claim at once', async () => {
    const first = await asWorker()
    const second = await asWorker()

    await insert(
      first.db,
      Array.from({ length: 200 }, (_, index) => due(`c${index}`)),
    )

    const claims = async (store: SurrealJobStore): Promise<string[]> => {
      const taken: string[] = []

      for (let round = 0; round < 60; round++) {
        const jobs = (
          await store.claim({ kinds: ['test.a'], limit: 4, now: NOW, leaseUntil: LEASE })
        )._unsafeUnwrap()

        taken.push(...jobs.map((job) => job.id))
      }

      return taken
    }
    const [one, two] = await Promise.all([claims(first.store), claims(second.store)])
    const all = [...one, ...two]

    expect(all).toHaveLength(200)
    expect(new Set(all).size).toBe(200)
  })

  it('ends two parents at once that make the same child, keeping one child', async () => {
    const first = await asWorker()
    const second = await asWorker()

    for (let round = 0; round < 20; round++) {
      await insert(first.db, [due(`p${round}a`), due(`p${round}b`)])

      const [a, b] = (
        await first.store.claim({ kinds: ['test.a'], limit: 2, now: NOW, leaseUntil: LEASE })
      )._unsafeUnwrap()

      if (a === undefined || b === undefined) {
        throw new Error('both parents are claimed')
      }

      const ended = await Promise.all([
        first.store.end({
          id: a.id,
          generation: a.generation,
          next: done,
          children: [child(`k${round}`)],
        }),
        second.store.end({
          id: b.id,
          generation: b.generation,
          next: done,
          children: [child(`k${round}`)],
        }),
      ])

      expect(ended.map((result) => result._unsafeUnwrap())).toEqual(['ended', 'ended'])
    }

    const [keys] = await first.db.db.query<[string[]]>(jobKeysStatement, { kind: 'test.child' })

    expect(keys.sort()).toEqual(Array.from({ length: 20 }, (_, round) => `k${round}`).sort())
  })
})
