import { afterEach, describe, expect, it } from 'vitest'

import { type IdentityId, identityIdFactory, idSchemas, jobIdFactory } from '@workspace/ids'
import { insertJobs, readJob } from '@workspace/jobs/testing'
import type { SendEmailPayload } from '@workspace/notifications'

import { linkToken } from '../mail/__fixtures__/outbox'

import { accountServicesOf, deviceHeaders, openAuth, signUpOn } from './__fixtures__/auth-instance'
import { AccountTeardown } from './account-teardown'

const closers: Array<() => Promise<void>> = []

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()))
})

const ANN = 'ann@example.test'
const PASSWORD = 'Pass-word-1'
const NEW_EMAIL = 'ann.new@example.test'

/** Whom each queued mail goes to, and the account it is about. */
const addressed = (queued: readonly SendEmailPayload[]) =>
  queued.map(({ mail, identity }) => ({ to: mail.to, identity }))

/** Ann signed up and verified on her laptop, and the services that change her account. */
async function harness() {
  const opened = await openAuth()

  closers.push(opened.close)

  const services = accountServicesOf(opened)
  const laptop = await signUpOn(opened.auth, ANN, deviceHeaders('laptop'))
  const identity: IdentityId = idSchemas.identity.schema.parse(laptop.user.id)
  const session = idSchemas.device_session.schema.parse(
    (
      await opened.auth.api.getSession({
        headers: new Headers({ authorization: `Bearer ${laptop.token}` }),
      })
    )?.session.id,
  )
  /** The notices queued so far of `template`. */
  const queued = async (template: string) =>
    (await opened.outbox.queued()).filter((payload) => payload.mail.template === template)

  return { ...opened, ...services, identity, session, queued }
}

describe('the notice of a changed password', () => {
  it('is queued in the reset’s transaction, once, and not by a reset its link refused', async () => {
    const { passwords, mails, outbox, identity, queued } = await harness()
    const seen = (await outbox.to(ANN)).length

    expect((await passwords.requestReset(ANN))._unsafeUnwrap()).toBe('asked')

    const token = linkToken(await outbox.next(ANN, seen))
    const hash = (await passwords.hash('New-pass-word-2'))._unsafeUnwrap()
    const reset = () =>
      mails
        .passwordChangedJob(identity)
        .then((notice) => passwords.reset(identity, token, hash, notice))

    expect((await reset())._unsafeUnwrap()).toBe('reset')
    // The link was spent: the same reset again changes nothing and queues nothing.
    expect((await reset())._unsafeUnwrap()).toBe('link-invalid')
    expect(addressed(await queued('password-changed'))).toEqual([{ to: ANN, identity }])
  })

  it('is queued in the change’s transaction, and not by a change its password refused', async () => {
    const { passwords, mails, identity, session, queued } = await harness()
    const change = (current: string, next: string) =>
      mails
        .passwordChangedJob(identity)
        .then((notice) => passwords.change(identity, session, current, next, notice))

    expect((await change('Wrong-pass-1', 'New-pass-word-2'))._unsafeUnwrap()).toEqual({
      kind: 'wrong-password',
    })
    expect(await queued('password-changed')).toEqual([])
    expect((await change(PASSWORD, 'New-pass-word-2'))._unsafeUnwrap().kind).toBe('changed')
    expect(await queued('password-changed')).toHaveLength(1)
  })
})

describe('the notice of a changed email', () => {
  it('is queued to the old address in the move’s transaction, once, and not by a move that found another email', async () => {
    const { emailChanges, mails, identity, queued } = await harness()
    const move = (from: string) =>
      mails
        .emailChangedJob(identity, ANN)
        .then((notice) => emailChanges.move(identity, from, NEW_EMAIL, notice))

    expect((await move('someone.else@example.test'))._unsafeUnwrap()).toBe(false)
    expect(await queued('email-changed')).toEqual([])
    expect((await move(ANN))._unsafeUnwrap()).toBe(true)
    // Moved already: the account's email is no longer the one the move is from.
    expect((await move(ANN))._unsafeUnwrap()).toBe(false)
    expect(addressed(await queued('email-changed'))).toEqual([{ to: ANN, identity }])
  })
})

describe('the deletion mail', () => {
  it('is queued with the pending deletion it links, carrying the check of that deletion', async () => {
    const { accountDeletions, mails, identity, queued } = await harness()
    const ask = () =>
      accountDeletions.ask(identity, (link) => mails.deleteAccountJob(identity, link))

    const first = (await ask())._unsafeUnwrap()
    const second = (await ask())._unsafeUnwrap()
    const read = async (token: string) => {
      const claims = (await accountDeletions.read(token))._unsafeUnwrap()

      return claims.kind === 'deletion' ? claims.claims.jti : undefined
    }

    expect((await queued('delete-account')).map(({ check }) => check)).toEqual([
      { link: 'delete-account', identity, jti: await read(first) },
      { link: 'delete-account', identity, jti: await read(second) },
    ])
  })
})

describe("the account's teardown", () => {
  it('removes every job of the account, whatever its status, and queues only its own notice, once', async () => {
    const { local, mails, identity, queued } = await harness()
    const teardown = new AccountTeardown(local)
    const other = identityIdFactory.create()
    const job = (owner: IdentityId, status: 'waiting' | 'running' | 'done' | 'gave-up') => ({
      id: jobIdFactory.create(),
      kind: 'test.about-an-account',
      run_at: new Date(),
      status,
      payload: { identity: owner },
    })
    const mine = (['waiting', 'running', 'done', 'gave-up'] as const).map((status) =>
      job(identity, status),
    )
    const theirs = job(other, 'waiting')
    const addressee = (await teardown.addressee(identity))._unsafeUnwrap()

    await insertJobs(local, [...mine, theirs])

    const notice = mails.accountDeletedJob(addressee)

    ;(await teardown.remove(identity, notice))._unsafeUnwrap()
    // Run again over an account already gone: nothing more is removed or queued.
    ;(await teardown.remove(identity, mails.accountDeletedJob(addressee)))._unsafeUnwrap()

    for (const removed of mine) {
      expect(await readJob(local, removed.id)).toBeUndefined()
    }

    expect(await readJob(local, theirs.id)).toBeDefined()
    expect(await queued('account-deleted')).toEqual([
      { mail: { template: 'account-deleted', to: ANN, name: 'Ann', locale: 'en' } },
    ])
  })
})
