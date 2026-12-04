import { errAsync, okAsync } from 'neverthrow'
import { afterEach, describe, expect, it } from 'vitest'

import { interceptQueries, openTestDb } from '@workspace/data/testing'
import { identityIdFactory } from '@workspace/ids'
import type { SendEmailPayload } from '@workspace/notifications'
import { manualClock } from '@workspace/replica/testing'

import identityInsertStatement from './__fixtures__/identity-insert.surql'
import identityRemoveStatement from './__fixtures__/identity-remove.surql'
import { Outbox } from './__fixtures__/outbox'
import { MailQueue } from './mail-queue'
import enqueueStatement from './surql/mail-enqueue.surql'

const closers: Array<() => Promise<void>> = []

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()))
})

const NOW = Date.UTC(2026, 11, 4, 10)

const payload: SendEmailPayload = {
  mail: { template: 'account-deleted', to: 'ann@example.test', name: 'Ann', locale: 'en' },
}

async function opened(before?: (text: string) => void | Promise<void>) {
  const local = (await openTestDb())._unsafeUnwrap()
  const errors: Array<{ code: string; message: string }> = []
  const queue = new MailQueue({
    directory: before === undefined ? local : interceptQueries(local, before),
    clock: manualClock(NOW),
    log: { error: ({ code }, message) => errors.push({ code, message }) },
  })

  closers.push(local.close)

  return { local, queue, errors, outbox: new Outbox(local) }
}

const enqueueing = (text: string): boolean => text === enqueueStatement

describe('MailQueue', () => {
  it('drafts the job of a mail for its change’s transaction, due now', async () => {
    const { queue } = await opened()
    const job = queue.job('a notice', payload)

    expect(job).toMatchObject({ kind: 'send.email', payload, run_at: new Date(NOW) })
  })

  it('drafts nothing for a mail the worker does not send, logging its code', async () => {
    const { queue, errors } = await opened()
    const refused = { mail: { ...payload.mail, template: 'email-changed' }, link: 'https://x.test' }

    expect(queue.job('a notice', refused as SendEmailPayload)).toBeUndefined()
    expect(errors).toEqual([{ code: 'jobs:PAYLOAD_INVALID', message: 'a notice was not queued' }])
  })

  it('queues a mail on its own, the caller waiting for none of it', async () => {
    let release = (): void => undefined
    const { queue, outbox } = await opened((text) =>
      enqueueing(text) ? new Promise<void>((resolve) => (release = resolve)) : undefined,
    )

    queue.enqueue('a notice', () => okAsync(payload))

    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(await outbox.queued()).toEqual([])

    release()
    await queue.drained()

    expect(await outbox.queued()).toEqual([payload])
  })

  it('logs by its code a mail it could not read, and queues nothing', async () => {
    const { queue, errors, outbox } = await opened()

    queue.enqueue('a notice', () => errAsync({ code: 'mail:LOCALE_UNREADABLE' }))
    await queue.drained()

    expect(errors).toEqual([{ code: 'mail:LOCALE_UNREADABLE', message: 'a notice was not queued' }])
    expect(await outbox.queued()).toEqual([])
  })

  it('logs a queuing the directory refused, and a read that threw, naming nothing of the mail', async () => {
    const { queue, errors, outbox } = await opened((text) => {
      if (enqueueing(text)) {
        throw new Error('ann@example.test could not be written')
      }
    })

    queue.enqueue('a notice', () => okAsync(payload))
    queue.enqueue('another notice', () => {
      throw new Error('ann@example.test could not be read')
    })
    await queue.drained()

    expect(errors).toHaveLength(2)
    expect(errors).toEqual(
      expect.arrayContaining([
        { code: 'data:WRITE_FAILED', message: 'a notice could not be queued' },
        { code: 'mail:SEND_FAILED', message: 'another notice failed' },
      ]),
    )
    expect(await outbox.queued()).toEqual([])
  })

  it('queues a mail about an account only while the account exists when it is queued', async () => {
    const held: Array<() => void> = []
    const { local, queue, outbox } = await opened((text) =>
      enqueueing(text) ? new Promise<void>((resolve) => held.push(resolve)) : undefined,
    )
    const kept = identityIdFactory.create()
    const removed = identityIdFactory.create()
    const about = (identity: typeof kept): SendEmailPayload => ({
      mail: { template: 'password-changed', to: 'ann@example.test', name: 'Ann', locale: 'en' },
      link: 'https://localhost:5443/forgot-password',
      identity,
    })

    await local.db.query(identityInsertStatement, { identity: kept, email: 'kept@example.test' })
    await local.db.query(identityInsertStatement, { identity: removed, email: 'gone@example.test' })
    queue.enqueue('a notice', () => okAsync(about(kept)))
    queue.enqueue('a notice', () => okAsync(about(removed)))

    // Both were read and drafted; the account of one is removed before its insert ran.
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(held).toHaveLength(2)
    await local.db.query(identityRemoveStatement, { identity: removed })

    for (const resume of held) {
      resume()
    }

    await queue.drained()

    expect((await outbox.queued()).map((payload) => payload.identity)).toEqual([kept])
  })
})
