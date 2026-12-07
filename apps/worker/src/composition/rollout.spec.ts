import { afterEach, describe, expect, it } from 'vitest'

import type { LocalDb } from '@workspace/data'
import { openTestDb } from '@workspace/data/testing'
import { identityIdFactory } from '@workspace/ids'
import { JobExecutor, JobHandlers, jobDraft } from '@workspace/jobs'
import { jobDraftRow, SurrealJobStore } from '@workspace/jobs/adapters'
import { readJob } from '@workspace/jobs/testing'
import { createLogger } from '@workspace/logger'
import { SEND_EMAIL, type SendEmailPayload } from '@workspace/notifications'
import { manualClock } from '@workspace/replica/testing'

import verificationInsertStatement from '../deliveries/adapters/__fixtures__/verification-insert.surql'
import { jobsPurge } from '../jobs-purge'
import { Outbox } from '../mail/__fixtures__/outbox'

import enqueueStatement from './__fixtures__/job-enqueue.surql'
import { workerHandlers } from './root'

const closers: Array<() => Promise<void>> = []

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()))
})

const NOW = Date.UTC(2026, 11, 4, 10)
const log = createLogger('rollout-spec', { level: 'silent' })

const notice: SendEmailPayload = {
  mail: { template: 'password-changed', to: 'ann@example.test', name: 'Ann', locale: 'en' },
  link: 'https://localhost:5443/forgot-password',
}

/** A directory with one `send.email` job of `payload`, queued as the gateway queues one. */
async function queued(payload: SendEmailPayload = notice) {
  const db = (await openTestDb())._unsafeUnwrap()
  const draft = jobDraft(SEND_EMAIL, payload, { runAt: new Date(NOW) })._unsafeUnwrap()

  closers.push(db.close)
  await db.db.query(enqueueStatement, { job: jobDraftRow(draft) })

  return { db, id: draft.id }
}

/** One poll of a worker registering `handlers`: what it claimed, each run and ended. */
async function poll(db: LocalDb, handlers: (store: SurrealJobStore) => JobHandlers) {
  const store = new SurrealJobStore({ db })
  const clock = manualClock(NOW)
  const executor = new JobExecutor({ store, handlers: handlers(store), clock, log })
  const claimed = (await executor.claim(4))._unsafeUnwrap()

  for (const job of claimed) {
    ;(
      await executor.end(job, await executor.attempt(job, new AbortController().signal))
    )._unsafeUnwrap()
  }

  return claimed.map((job) => job.kind)
}

describe('a worker beside a gateway of a newer release', () => {
  it('leaves send.email waiting while it does not know the kind, and a worker that knows it sends it', async () => {
    const { db, id } = await queued()
    const outbox = new Outbox()

    // A worker of the release before the mails: it runs the purge alone.
    expect(
      await poll(db, (store) =>
        new JobHandlers().add(jobsPurge({ store, clock: manualClock(NOW) })),
      ),
    ).toEqual([])
    expect(await readJob(db, id)).toMatchObject({ status: 'waiting', failures: 0 })

    // A worker of this release: it knows send.email.
    expect(
      await poll(db, (store) =>
        workerHandlers({ store, db, mail: outbox, clock: manualClock(NOW), log }),
      ),
    ).toEqual(['send.email'])
    expect(outbox.sent.map((mail) => mail.to)).toEqual(['ann@example.test'])

    const ended = await readJob(db, id)

    expect(ended).toMatchObject({ status: 'done', payload: { mail: notice.mail } })
    // The link carried by the payload is cleared once the job finished.
    expect(ended).not.toHaveProperty('payload.link')
  })
})

describe('a reset mail whose account is gone', () => {
  it('is not sent, even with its reset row left behind, and clears its tokens', async () => {
    const identity = identityIdFactory.create()
    const { db, id } = await queued({
      mail: { template: 'reset-password', to: 'ann@example.test', name: 'Ann', locale: 'en' },
      link: 'https://localhost:5443/reset-password?token=r3s3t',
      check: { link: 'reset-password', identity, token: 'r3s3t' },
      identity,
    })
    const outbox = new Outbox()

    // A reset row a teardown did not see, unexpired: its account is gone all the same.
    await db.db.query(verificationInsertStatement, {
      identifier: 'reset-password:r3s3t',
      value: identity,
      expires_at: new Date(NOW + 3_600_000),
    })

    expect(
      await poll(db, (store) =>
        workerHandlers({ store, db, mail: outbox, clock: manualClock(NOW), log }),
      ),
    ).toEqual(['send.email'])
    expect(outbox.sent).toEqual([])

    const ended = await readJob(db, id)

    expect(ended).toMatchObject({ status: 'done' })
    expect(ended).not.toHaveProperty('payload.link')
    expect(ended).not.toHaveProperty('payload.check')
  })
})
