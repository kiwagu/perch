import { afterEach, describe, expect, it } from 'vitest'

import type { LocalDb } from '@workspace/data'
import { openTestDb } from '@workspace/data/testing'
import { jobIdFactory } from '@workspace/ids'

import type { JobDraft } from '../domain/job-draft.rule'

import enqueueOnTransitionStatement from './__fixtures__/enqueue-on-transition.surql'
import enqueueThenThrowStatement from './__fixtures__/enqueue-then-throw.surql'
import explainIdentityJobsStatement from './__fixtures__/explain-identity-jobs.surql'
import jobEnqueueOneStatement from './__fixtures__/job-enqueue-one.surql'
import jobIdsStatement from './__fixtures__/job-ids.surql'
import jobRowStatement from './__fixtures__/job-row.surql'
import jobsOfIdentityStatement from './__fixtures__/jobs-of-identity.surql'
import verificationInsertStatement from './__fixtures__/verification-insert.surql'
import { jobDraftRow } from './job-rows'

const closers: Array<() => Promise<void>> = []

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()))
})

const RUN_AT = new Date('2026-12-04T10:00:00Z')

const draft = (payload: Record<string, unknown> = { identity: 'idn_a' }): JobDraft => ({
  id: jobIdFactory.create(),
  kind: 'test.mail',
  payload,
  runAt: RUN_AT,
})

async function open(): Promise<LocalDb> {
  const db = (await openTestDb())._unsafeUnwrap()

  closers.push(db.close)

  return db
}

const jobIds = async (db: LocalDb): Promise<string[]> =>
  (await db.db.query<[string[]]>(jobIdsStatement))[0]

describe('a job a source inserts in its own transaction (fn::job_enqueue)', () => {
  it('inserts the draft as a waiting job, its row as the store reads it', async () => {
    const db = await open()
    const job = draft({ identity: 'idn_a', to: 'a@example.test' })

    await db.db.query(jobEnqueueOneStatement, { job: jobDraftRow(job) })

    const [row] = await db.db.query<[Record<string, unknown>]>(jobRowStatement, { id: job.id })

    expect(JSON.parse(JSON.stringify(row))).toMatchObject({
      id: job.id,
      kind: 'test.mail',
      payload: { identity: 'idn_a', to: 'a@example.test' },
      status: 'waiting',
      failures: 0,
      expiries: 0,
    })
    expect(new Date(String((row as { run_at: unknown }).run_at)).getTime()).toBe(RUN_AT.getTime())
  })

  it('inserts nothing for no draft', async () => {
    const db = await open()

    await db.db.query(jobEnqueueOneStatement, { job: undefined })

    expect(await jobIds(db)).toEqual([])
  })

  it('keeps no job of a transaction that fails after it', async () => {
    const db = await open()

    await expect(
      db.db.query(enqueueThenThrowStatement, { job: jobDraftRow(draft()) }),
    ).rejects.toThrow(/the change failed/)
    expect(await jobIds(db)).toEqual([])
  })

  it('adds one job for one transition, however often its statement runs again', async () => {
    const db = await open()
    const id = 'transition'

    await db.db.query(verificationInsertStatement, { id })

    const first = await db.db.query<unknown[]>(enqueueOnTransitionStatement, {
      id,
      job: jobDraftRow(draft()),
    })
    const replay = await db.db.query<unknown[]>(enqueueOnTransitionStatement, {
      id,
      job: jobDraftRow(draft()),
    })

    // The answer stays the RETURN second to last: the insert adds no slot of its own.
    expect(first.at(-2)).toBe(true)
    expect(replay.at(-2)).toBe(false)
    expect(first).toHaveLength(replay.length)
    expect(await jobIds(db)).toHaveLength(1)
  })

  it("reads an account's jobs through the index on the identity its payload names", async () => {
    const db = await open()

    for (let index = 0; index < 50; index += 1) {
      await db.db.query(jobEnqueueOneStatement, {
        job: jobDraftRow(draft({ identity: `idn_${index % 5}` })),
      })
    }

    const [plan] = await db.db.query<[unknown]>(explainIdentityJobsStatement, {
      identity: 'idn_3',
    })

    expect(JSON.stringify(plan)).toContain('"index":"job_identity"')
    expect(
      (await db.db.query<[string[]]>(jobsOfIdentityStatement, { identity: 'idn_3' }))[0],
    ).toHaveLength(10)
  })
})
