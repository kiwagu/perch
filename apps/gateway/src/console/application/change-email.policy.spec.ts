import { describe, expect, it, vi } from 'vitest'

import { identityIdFactory } from '@workspace/ids'
import { CONTRACT_VALUES } from '@workspace/kernel'

import {
  holdTurn,
  postTo,
  signedInOn,
  turnsAsked,
} from '../../auth/auth-handler/__fixtures__/mount'
import { IDENTITY_EMAIL_CHANGES } from '../../limits/windows'
import { linkToken } from '../../mail/__fixtures__/outbox'
import {
  askerOf,
  type ConsolePortsMount,
  consolePortsOnMount,
  outcomeOf,
} from '../__fixtures__/console-ports'

import { changeAccountEmail } from './change-email.policy'

/** The account the operator acts on. */
const BOB = 'bob@example.test'

/** Another account, whose email is taken. */
const CAT = 'cat@example.test'

/** The new email an operator gives bob's account. */
const NEW_EMAIL = 'robert@elsewhere.test'

/** The most characters an email has, as the contract says it. */
const { maxLength: MAX_ADDRESS } = CONTRACT_VALUES.email

/** An email of exactly `length` characters. */
const emailOf = (length: number): string =>
  `${'r'.repeat(length - '@example.test'.length)}@example.test`

/** Another client address, which nothing the operator asks charges. */
const ELSEWHERE = '203.0.113.20'

/** The confirmation of a new email with the link's `token`, as the new mailbox opens it. */
const confirm = (mounted: ConsolePortsMount, token: string) =>
  mounted.route(postTo('/auth/confirm-email', { token }), ELSEWHERE)

/** The operator's change of `id`'s email to `email`, from `from`, as a spec compares its answer. */
const changing = (mounted: ConsolePortsMount) => {
  const change = changeAccountEmail(mounted.ports)

  return async (id: string, email: string, from?: string) =>
    outcomeOf(await change(askerOf(mounted.operator, from), { id, email }))
}

describe('changeAccountEmail', () => {
  it('mails the new email its confirmation link, the account keeping its email until it is opened', async () => {
    const mounted = await consolePortsOnMount()
    const bob = await signedInOn(mounted, BOB, ['desk'])

    expect(await changing(mounted)(bob.identity, `  ${NEW_EMAIL.toUpperCase()} `)).toEqual({
      ok: undefined,
    })

    const mail = await mounted.outbox.next(NEW_EMAIL)
    const link = new URL(/https?:\/\/\S+/.exec(mail.text)?.[0] ?? expect.unreachable('a link'))

    expect(mail.subject).toBe('Confirm your new email for Perch')
    expect(link.origin + link.pathname).toBe('http://localhost/confirm-email')
    expect(await mounted.identityOf(BOB)).toBe(bob.identity)
  })

  it('changes the email once the link is opened: verified, signing the account in, the old email told', async () => {
    const mounted = await consolePortsOnMount()
    const bob = await signedInOn(mounted, BOB, ['desk'])

    expect(await changing(mounted)(bob.identity, NEW_EMAIL)).toEqual({ ok: undefined })
    expect((await confirm(mounted, linkToken(await mounted.outbox.next(NEW_EMAIL))))?.status).toBe(
      200,
    )
    expect(await mounted.card(bob.identity)).toMatchObject({
      email: NEW_EMAIL,
      emailVerified: true,
    })
    // The verification mail, then the notice of the change.
    expect((await mounted.outbox.next(BOB, 1)).subject).toBe('Your Perch account has a new email')
  })

  it('replaces the link of an earlier change, asked for by the account itself or by an operator', async () => {
    const mounted = await consolePortsOnMount()
    const bob = await signedInOn(mounted, BOB, ['desk'])
    // The account's own request keeps its change as this one does.
    const own = (
      await mounted.emailChanges.ask(bob.identity, BOB, 'own-choice@example.test')
    )._unsafeUnwrap().token

    expect(await changing(mounted)(bob.identity, 'first@example.test')).toEqual({ ok: undefined })

    const first = linkToken(await mounted.outbox.next('first@example.test'))

    expect(await changing(mounted)(bob.identity, NEW_EMAIL)).toEqual({ ok: undefined })

    const second = linkToken(await mounted.outbox.next(NEW_EMAIL))

    for (const replaced of [own, first]) {
      const refused = await confirm(mounted, replaced)

      expect(refused?.status).toBe(401)
      expect(await refused?.json()).toEqual({ code: 'link-invalid' })
    }

    expect((await confirm(mounted, second))?.status).toBe(200)
    expect(await mounted.identityOf(NEW_EMAIL)).toBe(bob.identity)
  })

  it.each([
    { what: 'an empty email', email: '' },
    { what: 'a text that is no email', email: 'robert' },
    { what: 'an email past the longest length', email: emailOf(MAX_ADDRESS + 1) },
  ])(
    "refuses $what email-invalid, mailing nothing and taking none of the account's changes",
    async ({ email }) => {
      const mounted = await consolePortsOnMount()
      const bob = await signedInOn(mounted, BOB, ['desk'])
      const sent = (await mounted.outbox.sent()).length

      expect(await changing(mounted)(bob.identity, email)).toEqual({ refused: 'email-invalid' })
      expect(await mounted.outbox.sent()).toHaveLength(sent)
      // The account's changes within the window are all still there.
      for (let n = 0; n < IDENTITY_EMAIL_CHANGES.limit; n += 1) {
        expect(mounted.limits.emailChangeMail(ELSEWHERE, bob.identity).allowed).toBe(true)
      }
    },
  )

  it('takes an email of the longest length and mails it', async () => {
    const mounted = await consolePortsOnMount()
    const bob = await signedInOn(mounted, BOB, ['desk'])
    const longest = emailOf(MAX_ADDRESS)

    expect(await changing(mounted)(bob.identity, longest)).toEqual({ ok: undefined })
    expect((await mounted.outbox.next(longest)).subject).toBe('Confirm your new email for Perch')
  })

  it.each([
    { what: 'an email another account holds', email: CAT },
    { what: 'an email another account holds, in another case', email: CAT.toUpperCase() },
    { what: "the account's own email", email: BOB },
  ])(
    'answers $what email-taken, mailing nothing and keeping the earlier change',
    async ({ email }) => {
      const mounted = await consolePortsOnMount()
      const bob = await signedInOn(mounted, BOB, ['desk'])

      await signedInOn(mounted, CAT, ['tablet'])

      const earlier = (
        await mounted.emailChanges.ask(bob.identity, BOB, 'own-choice@example.test')
      )._unsafeUnwrap().token
      const sent = (await mounted.outbox.sent()).length

      expect(await changing(mounted)(bob.identity, email)).toEqual({ refused: 'email-taken' })
      expect(await mounted.outbox.sent()).toHaveLength(sent)
      expect((await confirm(mounted, earlier))?.status).toBe(200)
    },
  )

  it('takes the changes of the account the contract allows within its window; the next is rate-limited and mails nothing', async () => {
    const mounted = await consolePortsOnMount()
    const bob = await signedInOn(mounted, BOB, ['desk'])

    for (let n = 0; n < IDENTITY_EMAIL_CHANGES.limit; n += 1) {
      expect(await changing(mounted)(bob.identity, `n${n}@example.test`)).toEqual({
        ok: undefined,
      })
    }

    // Another operator's address changes nothing: the account's own allowance is spent.
    expect(await changing(mounted)(bob.identity, NEW_EMAIL, ELSEWHERE)).toEqual({
      rateLimited: IDENTITY_EMAIL_CHANGES.windowMs / 1000,
    })
    expect(await mounted.outbox.to(NEW_EMAIL)).toEqual([])

    await mounted.clock.advance(IDENTITY_EMAIL_CHANGES.windowMs)

    expect(await changing(mounted)(bob.identity, NEW_EMAIL)).toEqual({ ok: undefined })
  })

  it("asks for the change in the account's turn, after the work asked of the account before it", async () => {
    const mounted = await consolePortsOnMount()
    const bob = await signedInOn(mounted, BOB, ['desk'])
    const release = await holdTurn(mounted.turns, bob.identity)
    const asked = turnsAsked(mounted.turns)
    const changed = changing(mounted)(bob.identity, NEW_EMAIL)

    await vi.waitFor(() => expect(asked(bob.identity)).toBe(1))
    expect(await mounted.outbox.to(NEW_EMAIL)).toEqual([])

    release()

    expect(await changed).toEqual({ ok: undefined })
    await mounted.outbox.next(NEW_EMAIL)
  })

  it('answers account-gone for an id no account has, and for an id of another form', async () => {
    const mounted = await consolePortsOnMount()

    for (const id of [identityIdFactory.create(), 'nonsense']) {
      expect(await changing(mounted)(id, NEW_EMAIL)).toEqual({ refused: 'account-gone' })
    }

    expect(await mounted.outbox.to(NEW_EMAIL)).toEqual([])
  })

  it('answers account-gone for an account removed while it waited for its turn', async () => {
    const mounted = await consolePortsOnMount()
    const bob = await signedInOn(mounted, BOB, ['desk'])
    const release = await holdTurn(mounted.turns, bob.identity)
    const asked = turnsAsked(mounted.turns)
    const changed = changing(mounted)(bob.identity, NEW_EMAIL)

    await vi.waitFor(() => expect(asked(bob.identity)).toBe(1))
    ;(await mounted.teardown.remove(bob.identity))._unsafeUnwrap()
    release()

    expect(await changed).toEqual({ refused: 'account-gone' })
    expect(await mounted.outbox.to(NEW_EMAIL)).toEqual([])
  })
})
