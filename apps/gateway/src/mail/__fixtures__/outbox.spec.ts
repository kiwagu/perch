import { afterEach, describe, expect, it } from 'vitest'

import type { LocalDb } from '@workspace/data'
import { openTestDb } from '@workspace/data/testing'
import { renderAccountMail } from '@workspace/email'
import { jobDraft } from '@workspace/jobs'
import { jobDraftRow } from '@workspace/jobs/adapters'
import { SEND_EMAIL, type SendEmailPayload } from '@workspace/notifications'

import enqueueStatement from '../surql/mail-enqueue.surql'

import { linkToken, Outbox } from './outbox'

const mail = (text: string) => ({ to: 'ann@example.test', subject: 'Confirm Ann', text, html: '' })

const closers: Array<() => Promise<void>> = []

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()))
})

async function directory(): Promise<LocalDb> {
  const db = (await openTestDb())._unsafeUnwrap()

  closers.push(db.close)

  return db
}

const LINK = 'https://localhost:5443/user/reset-password?token=r3s3t'

const queued: SendEmailPayload = {
  mail: { template: 'password-changed', to: 'ann@example.test', name: 'Ann', locale: 'en' },
  link: LINK,
}

/** Queues `payload` as the gateway's mail queue does, straight into the directory. */
async function queue(db: LocalDb, payload: SendEmailPayload): Promise<void> {
  const draft = jobDraft(SEND_EMAIL, payload, { runAt: new Date() })._unsafeUnwrap()

  await db.db.query(enqueueStatement, { job: jobDraftRow(draft) })
}

describe('Outbox', () => {
  it('hands over a mail queued after it was awaited, by the address in any case', async () => {
    const db = await directory()
    const outbox = new Outbox(db)
    const awaited = outbox.next('Ann@Example.test')

    await queue(db, queued)

    expect((await awaited).to).toBe('ann@example.test')
  })

  it('fails a wait with a fixed message that names no address', async () => {
    await expect(new Outbox(await directory()).next('ann@example.test', 0, 10)).rejects.toThrow(
      /^no awaited mail was sent in time$/,
    )
  })

  it('reads a mail queued for the worker, written as the worker writes it', async () => {
    const db = await directory()
    const outbox = new Outbox(db)
    const awaited = outbox.next('ann@example.test')

    await queue(db, queued)

    const written = (await renderAccountMail(queued.mail, queued.link))._unsafeUnwrap()

    expect(await awaited).toEqual(written)
    expect(await outbox.to('ann@example.test')).toEqual([written])
    expect(await outbox.sent()).toEqual([written])
    expect(await outbox.queued()).toEqual([queued])
  })

  it('keeps the queued mails in the order they came', async () => {
    const db = await directory()
    const outbox = new Outbox(db)
    const later: SendEmailPayload = {
      mail: { template: 'account-deleted', to: 'ann@example.test', name: 'Ann', locale: 'en' },
    }

    await queue(db, queued)
    await new Promise((resolve) => setTimeout(resolve, 5))
    await queue(db, later)

    expect((await outbox.to('ann@example.test')).map((each) => each.subject)).toEqual([
      'Your Perch password was changed',
      'Your Perch account was deleted',
    ])
  })
})

describe('linkToken', () => {
  it('reads the token of the link a mail carries', () => {
    expect(linkToken(mail('Hello\n\nhttps://localhost:5443/verify-email?token=a.b.c\n\nBye'))).toBe(
      'a.b.c',
    )
  })
  // Each case by a fixed label: a test report prints its title, and a mail's text may carry a link.
  it.each([
    ['no link', 'Hello, no link here'],
    ['a link without a token', 'Hello\n\nhttps://localhost:5443/verify-email?code=a.b.c'],
  ])(
    'fails with a fixed message that names nothing of the mail when it carries %s',
    (_label, text) => {
      expect(() => linkToken(mail(text))).toThrow(/^the mail carries no link with a token$/)
    },
  )
  it('fails with a fixed message that names nothing of a link it cannot read', () => {
    expect(() =>
      linkToken(mail('Hello\n\nhttps://localhost:99999/verify-email?token=a.b.c')),
    ).toThrow(/^the link of the mail cannot be read$/)
  })
})
