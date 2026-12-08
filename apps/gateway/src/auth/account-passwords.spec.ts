import { afterEach, describe, expect, it } from 'vitest'

import { recordId } from '@workspace/data'
import { type IdentityId, idSchemas } from '@workspace/ids'

import { linkToken } from '../mail/__fixtures__/outbox'

import { setBanned } from './__fixtures__/account-ban'
import { accountServicesOf, deviceHeaders, openAuth, signUpOn } from './__fixtures__/auth-instance'
import pendingChangeStatement from './__fixtures__/email-change-pending.surql'
import secondFactorConfirmStatement from './__fixtures__/second-factor-confirm.surql'
import signInCredentialStatement from './surql/sign-in-credential.surql'

const closers: Array<() => Promise<void>> = []

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()))
})

const ANN = 'ann@example.test'
const PASSWORD = 'Pass-word-1'
const NEW_PASSWORD = 'New-pass-word-2'

/** Ann signed up and verified on her laptop, signed in on her phone, and her password services. */
async function harness() {
  const opened = await openAuth()

  closers.push(opened.close)

  const services = accountServicesOf(opened)
  const laptop = await signUpOn(opened.auth, ANN, deviceHeaders('laptop'))
  const phone = await opened.auth.api.signInEmail({
    body: { email: ANN, password: PASSWORD },
    headers: deviceHeaders('phone'),
  })
  const identity: IdentityId = idSchemas.identity.schema.parse(laptop.user.id)
  const sessions = { laptop: laptop.token, phone: phone.token }
  const live = async (token: string): Promise<boolean> =>
    (await opened.auth.api.getSession({
      headers: new Headers({ authorization: `Bearer ${token}` }),
    })) !== null
  const sessionOf = async (token: string) => {
    const read = await opened.auth.api.getSession({
      headers: new Headers({ authorization: `Bearer ${token}` }),
    })

    return idSchemas.device_session.schema.parse(read?.session.id)
  }
  const resetLink = async (): Promise<string> => {
    const seen = (await opened.outbox.to(ANN)).length

    expect((await services.passwords.requestReset(ANN))._unsafeUnwrap()).toBe('asked')

    return linkToken(await opened.outbox.next(ANN, seen))
  }
  const pending = async (): Promise<unknown[]> => {
    const [rows] = await opened.local.db.query<[unknown[]]>(pendingChangeStatement, { identity })

    return rows
  }

  const askDeletion = async () => {
    const token = (await services.accountDeletions.ask(identity))._unsafeUnwrap()
    const read = (await services.accountDeletions.read(token))._unsafeUnwrap()

    return read.kind === 'deletion' ? read.claims : expect.unreachable('a deletion')
  }

  return {
    ...opened,
    ...services,
    identity,
    sessions,
    live,
    sessionOf,
    resetLink,
    pending,
    askDeletion,
  }
}

describe('AccountPasswords', () => {
  it('asks for a reset mail for any email, and refuses one that is not an email', async () => {
    const { passwords } = await harness()

    expect((await passwords.requestReset(ANN))._unsafeUnwrap()).toBe('asked')
    expect((await passwords.requestReset('ghost@example.test'))._unsafeUnwrap()).toBe('asked')
    expect((await passwords.requestReset('not an email'))._unsafeUnwrap()).toBe('refused')
  })

  it("reads an email's account, in any case, with its hash, whether it is banned, whether its second factor is on and its start, and none for an email no account has", async () => {
    const { passwords, identity, local } = await harness()
    const before = (await passwords.credentialOf('Ann@Example.test'))._unsafeUnwrap()

    expect(before).toEqual({
      identity,
      hash: before?.hash,
      banned: false,
      secondFactor: false,
      start: { name: 'Ann', locale: 'en' },
    })
    expect(before?.hash).toMatch(/^\$argon2id\$/)

    await setBanned(local, identity, true)

    expect((await passwords.credentialOf(ANN))._unsafeUnwrap()).toEqual({ ...before, banned: true })

    await local.db.query(secondFactorConfirmStatement, { identity })

    expect((await passwords.credentialOf(ANN))._unsafeUnwrap()).toEqual({
      ...before,
      banned: true,
      secondFactor: true,
    })
    expect((await passwords.credentialOf('ghost@example.test'))._unsafeUnwrap()).toBeUndefined()
  })

  it("checks a password against the account's credential row", async () => {
    const { passwords, identity } = await harness()

    expect((await passwords.matches(identity, PASSWORD))._unsafeUnwrap()).toBe(true)
    expect((await passwords.matches(identity, 'Wrong-pass-1'))._unsafeUnwrap()).toBe(false)
    expect(
      (
        await passwords.matches(
          idSchemas.identity.schema.parse('idn_0000000000000000.0000000000'),
          PASSWORD,
        )
      )._unsafeUnwrap(),
    ).toBe(false)
  })

  it('resets the password with a live link, spending it and every other one, ending every session and the pending change', async () => {
    const { passwords, emailChanges, identity, sessions, live, resetLink, pending, resets } =
      await harness()
    const token = await resetLink()

    ;(await emailChanges.ask(identity, ANN, 'ann.new@example.test'))._unsafeUnwrap().token

    const hash = (await passwords.hash(NEW_PASSWORD))._unsafeUnwrap()

    expect((await passwords.reset(identity, 'no-such-token', hash))._unsafeUnwrap()).toBe(
      'link-invalid',
    )
    expect((await passwords.reset(identity, token, hash))._unsafeUnwrap()).toBe('reset')
    expect((await resets.read(token))._unsafeUnwrap()).toBeUndefined()
    expect(await live(sessions.laptop)).toBe(false)
    expect(await live(sessions.phone)).toBe(false)
    expect(await pending()).toEqual([])
    expect((await passwords.matches(identity, NEW_PASSWORD))._unsafeUnwrap()).toBe(true)
    expect((await passwords.reset(identity, token, hash))._unsafeUnwrap()).toBe('link-invalid')
  })

  it('ends the pending deletion of the account when it resets the password', async () => {
    const { passwords, accountDeletions, identity, resetLink, askDeletion } = await harness()
    const token = await resetLink()
    const deletion = await askDeletion()
    const hash = (await passwords.hash(NEW_PASSWORD))._unsafeUnwrap()

    expect((await passwords.reset(identity, token, hash))._unsafeUnwrap()).toBe('reset')
    expect((await accountDeletions.claim(deletion))._unsafeUnwrap()).toBe(false)
  })

  it('answers link-expired for a link past its hour on the clock, changing nothing', async () => {
    const { passwords, identity, sessions, live, resetLink, resets, clock } = await harness()
    const token = await resetLink()
    const link = (await resets.read(token))._unsafeUnwrap() ?? expect.unreachable('a link')
    const hash = (await passwords.hash(NEW_PASSWORD))._unsafeUnwrap()

    await clock.advance(link.expiresAt.getTime() - clock.now())

    expect((await passwords.reset(identity, token, hash))._unsafeUnwrap()).toBe('link-expired')
    expect((await resets.read(token))._unsafeUnwrap()).toBeDefined()
    expect(await live(sessions.laptop)).toBe(true)
    expect((await passwords.matches(identity, PASSWORD))._unsafeUnwrap()).toBe(true)
  })

  it('changes the password for a live session, ending the other sessions, the reset links and the pending change', async () => {
    const {
      passwords,
      emailChanges,
      identity,
      sessions,
      live,
      sessionOf,
      resetLink,
      pending,
      resets,
    } = await harness()
    const token = await resetLink()
    const laptop = await sessionOf(sessions.laptop)

    ;(await emailChanges.ask(identity, ANN, 'ann.new@example.test'))._unsafeUnwrap().token

    expect(
      (await passwords.change(identity, laptop, 'Wrong-pass-1', NEW_PASSWORD))._unsafeUnwrap(),
    ).toEqual({
      kind: 'wrong-password',
    })
    expect(await live(sessions.phone)).toBe(true)
    expect(
      (await passwords.change(identity, laptop, PASSWORD, NEW_PASSWORD))._unsafeUnwrap(),
    ).toEqual({
      kind: 'changed',
      devices: ['phone'],
    })
    expect(await live(sessions.laptop)).toBe(true)
    expect(await live(sessions.phone)).toBe(false)
    expect((await resets.read(token))._unsafeUnwrap()).toBeUndefined()
    expect(await pending()).toEqual([])
    expect((await passwords.matches(identity, NEW_PASSWORD))._unsafeUnwrap()).toBe(true)
  })

  it('ends the pending deletion of the account when it changes the password', async () => {
    const { passwords, accountDeletions, identity, sessions, sessionOf, askDeletion } =
      await harness()
    const laptop = await sessionOf(sessions.laptop)
    const deletion = await askDeletion()

    expect(
      (await passwords.change(identity, laptop, PASSWORD, NEW_PASSWORD))._unsafeUnwrap().kind,
    ).toBe('changed')
    expect((await accountDeletions.claim(deletion))._unsafeUnwrap()).toBe(false)
  })

  it('changes nothing for a session that is no longer live', async () => {
    const { passwords, identity, sessions, live, sessionOf, auth } = await harness()
    const laptop = await sessionOf(sessions.laptop)

    await auth.api.signOut({ headers: new Headers({ authorization: `Bearer ${sessions.laptop}` }) })

    expect(
      (await passwords.change(identity, laptop, PASSWORD, NEW_PASSWORD))._unsafeUnwrap(),
    ).toEqual({
      kind: 'unauthorized',
    })
    expect(await live(sessions.phone)).toBe(true)
    expect((await passwords.matches(identity, PASSWORD))._unsafeUnwrap()).toBe(true)
  })

  it("reads a sign-in's credential row, profile and settings through their indexes, never every row of a table", async () => {
    const { local, identity } = await harness()
    // Every sign-in by password runs the statement two or three times, so a read of a whole table
    // would grow with the number of accounts. The plan of the statement's own text shows its read
    // of the identity; each read of the identity's rows sits in a block, whose plan that one
    // hides, so each is explained alone with the block's key bound to the identity.
    const [plan] = await local.db.query<[string]>(`EXPLAIN ${signInCredentialStatement}`, {
      email: ANN,
    })

    expect(plan).not.toContain('TableScan')
    expect(plan).toContain('index: identity_email')

    const bound = { identity: recordId('identity', identity) }
    const reads = await Promise.all(
      [...signInCredentialStatement.matchAll(/\(\s*(SELECT\b[\s\S]*?\bLIMIT 1)\s*\)/g)].map(
        async ([, read]) => (await local.db.query<[string]>(`EXPLAIN ${read}`, bound))[0],
      ),
    )

    expect(reads.map((read) => /index: (\w+)/.exec(read)?.[1])).toEqual([
      'account_identity',
      'profile_identity',
      'settings_identity',
    ])
    for (const read of reads) {
      expect(read).not.toContain('TableScan')
      expect(read).toContain(identity)
    }
  })
})
