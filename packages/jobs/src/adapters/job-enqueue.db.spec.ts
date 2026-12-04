import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { LocalDb } from '@workspace/data'
import { jobIdFactory } from '@workspace/ids'

import type { JobDraft } from '../domain/job-draft.rule'

import enqueueOnTransitionStatement from './__fixtures__/enqueue-on-transition.surql'
import enqueueThenThrowStatement from './__fixtures__/enqueue-then-throw.surql'
import explainIdentityJobsStatement from './__fixtures__/explain-identity-jobs.surql'
import jobEnqueueOneStatement from './__fixtures__/job-enqueue-one.surql'
import jobIdsStatement from './__fixtures__/job-ids.surql'
import { openStand, removeStand } from './__fixtures__/stand'
import verificationInsertStatement from './__fixtures__/verification-insert.surql'
import { jobDraftRow } from './job-rows'

const open: LocalDb[] = []

beforeEach(async () => {
  open.push(await openStand())
})

afterEach(async () => {
  await Promise.all(open.splice(0).map((db) => db.close()))
})

afterAll(removeStand)

const stand = (): LocalDb => open[0] ?? expect.unreachable('the stand is open')

const draft = (payload: Record<string, unknown> = { identity: 'idn_a' }): JobDraft => ({
  id: jobIdFactory.create(),
  kind: 'test.mail',
  payload,
  runAt: new Date('2026-12-04T10:00:00Z'),
})

const jobIds = async (db: LocalDb): Promise<string[]> =>
  (await db.db.query<[string[]]>(jobIdsStatement))[0]

describe('a job a source inserts in its own transaction, on the stand’s SurrealDB', () => {
  it('is rolled back with a transaction that fails after it', async () => {
    const db = stand()

    await expect(
      db.db.query(enqueueThenThrowStatement, { job: jobDraftRow(draft()) }),
    ).rejects.toThrow(/the change failed/)
    expect(await jobIds(db)).toEqual([])
  })

  it('adds nothing when its statement runs again once its change was made', async () => {
    const db = stand()

    await db.db.query(verificationInsertStatement, { id: 'replayed' })

    const first = await db.db.query<unknown[]>(enqueueOnTransitionStatement, {
      id: 'replayed',
      job: jobDraftRow(draft()),
    })
    // A replay after a commit whose answer was lost: the same statement, a new draft.
    const replay = await db.db.query<unknown[]>(enqueueOnTransitionStatement, {
      id: 'replayed',
      job: jobDraftRow(draft()),
    })

    expect([first.at(-2), replay.at(-2)]).toEqual([true, false])
    expect(await jobIds(db)).toHaveLength(1)
  })

  it("reads an account's jobs through the index on the identity its payload names", async () => {
    const db = stand()

    for (let index = 0; index < 20; index += 1) {
      await db.db.query(jobEnqueueOneStatement, {
        job: jobDraftRow(draft({ identity: `idn_${index % 4}` })),
      })
    }

    const [plan] = await db.db.query<[unknown]>(explainIdentityJobsStatement, { identity: 'idn_1' })

    expect(JSON.stringify(plan)).toContain('"index":"job_identity"')
  })
})
