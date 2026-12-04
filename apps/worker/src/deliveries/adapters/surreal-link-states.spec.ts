import { afterEach, describe, expect, it } from 'vitest'

import type { LocalDb } from '@workspace/data'
import { openTestDb } from '@workspace/data/testing'
import { identityIdFactory, invitationIdFactory } from '@workspace/ids'
import type { LinkCheck } from '@workspace/notifications'

import identityInsertStatement from './__fixtures__/identity-insert.surql'
import invitationInsertStatement from './__fixtures__/invitation-insert.surql'
import verificationInsertStatement from './__fixtures__/verification-insert.surql'
import { SurrealLinkStates } from './surreal-link-states'

const closers: Array<() => Promise<void>> = []

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()))
})

const EXPIRES = new Date('2026-12-04T11:00:00Z')
const identity = identityIdFactory.create()

async function open(): Promise<{ db: LocalDb; links: SurrealLinkStates }> {
  const db = (await openTestDb())._unsafeUnwrap()

  closers.push(db.close)

  return { db, links: new SurrealLinkStates({ db }) }
}

describe('SurrealLinkStates', () => {
  it('reads the account a verification link names: its email and whether it is verified', async () => {
    const { db, links } = await open()

    await db.db.query(identityInsertStatement, {
      identity,
      email: 'ada@example.test',
      verified: false,
    })

    const check = { link: 'verification', identity, expiresAt: 1 } as const

    expect((await links.read(check))._unsafeUnwrap()).toEqual({
      link: 'verification',
      account: { email: 'ada@example.test', verified: false },
    })
    expect(
      (await links.read({ ...check, identity: identityIdFactory.create() }))._unsafeUnwrap(),
    ).toEqual({ link: 'verification', account: undefined })
  })

  it('reads a reset link by its token, and nothing for a token no row holds', async () => {
    const { db, links } = await open()

    await db.db.query(identityInsertStatement, {
      identity,
      email: 'ada@example.test',
      verified: true,
    })
    await db.db.query(verificationInsertStatement, {
      identifier: 'reset-password:t1',
      value: identity,
      expires_at: EXPIRES,
    })

    expect(
      (await links.read({ link: 'reset-password', identity, token: 't1' }))._unsafeUnwrap(),
    ).toEqual({
      link: 'reset-password',
      row: { value: identity, expiresAt: EXPIRES.getTime() },
    })
    expect(
      (await links.read({ link: 'reset-password', identity, token: 't2' }))._unsafeUnwrap(),
    ).toEqual({ link: 'reset-password', row: undefined })
  })

  it.each([
    ['confirm-email', 'change-email:'],
    ['delete-account', 'delete-account:'],
  ] as const)('reads the account’s pending %s row', async (link, prefix) => {
    const { db, links } = await open()

    await db.db.query(identityInsertStatement, {
      identity,
      email: 'ada@example.test',
      verified: true,
    })
    await db.db.query(verificationInsertStatement, {
      identifier: `${prefix}${identity}`,
      value: 'j1',
      expires_at: EXPIRES,
    })

    expect((await links.read({ link, identity, jti: 'j1' }))._unsafeUnwrap()).toEqual({
      link,
      row: { value: 'j1', expiresAt: EXPIRES.getTime() },
    })
    expect(
      (
        await links.read({
          link,
          identity: identityIdFactory.create(),
          jti: 'j1',
        })
      )._unsafeUnwrap(),
    ).toEqual({ link, row: undefined })
  })

  it.each([
    ['reset-password', 'reset-password:t1', identity, { token: 't1' }],
    ['confirm-email', `change-email:${identity}`, 'j1', { jti: 'j1' }],
    ['delete-account', `delete-account:${identity}`, 'j1', { jti: 'j1' }],
  ] as const)(
    'reads no pending %s row of an account that is gone, whatever row is left',
    async (link, identifier, value, carried) => {
      const { db, links } = await open()

      // A row a teardown did not see: the account it belongs to is gone.
      await db.db.query(verificationInsertStatement, { identifier, value, expires_at: EXPIRES })

      expect(
        (await links.read({ link, identity, ...carried } as LinkCheck))._unsafeUnwrap(),
      ).toEqual({ link, row: undefined })
    },
  )

  it('reads an invitation: its token and expiry, and nothing once it is gone', async () => {
    const { db, links } = await open()
    const invitation = invitationIdFactory.create()

    await db.db.query(invitationInsertStatement, {
      id: invitation,
      link_token: 'k1',
      expires_at: EXPIRES,
    })

    expect(
      (await links.read({ link: 'invitation', invitation, token: 'k1' }))._unsafeUnwrap(),
    ).toEqual({
      link: 'invitation',
      invitation: { token: 'k1', expiresAt: EXPIRES.getTime() },
    })
    expect(
      (
        await links.read({
          link: 'invitation',
          invitation: invitationIdFactory.create(),
          token: 'k1',
        })
      )._unsafeUnwrap(),
    ).toEqual({ link: 'invitation', invitation: undefined })
  })
})
