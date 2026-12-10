import { okAsync } from 'neverthrow'
import { describe, expect, it, vi } from 'vitest'

import { identityIdFactory } from '@workspace/ids'

import { deviceHeaders, signUpOn } from '../../auth/__fixtures__/auth-instance'
import {
  holdTurn,
  PASSWORD,
  postTo,
  signedInOn,
  turnsAsked,
} from '../../auth/auth-handler/__fixtures__/mount'
import { linkToken } from '../../mail/__fixtures__/outbox'
import {
  askerOf,
  type ConsolePortsMount,
  consolePortsOnMount,
  outcomeOf,
} from '../__fixtures__/console-ports'

import { changeAccountEmail } from './change-email.policy'
import { sendAccountReset } from './send-reset.policy'

/** The account the operator acts on. */
const BOB = 'bob@example.test'

/** The email an operator moves bob's account to. */
const NEW_EMAIL = 'robert@elsewhere.test'

/** Another client address, which nothing the operator asks charges. */
const ELSEWHERE = '203.0.113.20'

/** The subjects of the reset mail, in each language. */
const RESET_SUBJECT = {
  en: 'Set a new password for Perch',
  es: 'Elige una contraseña nueva para Perch',
}

/** The mails to `email` whose subject is `subject`. */
const mailsTitled = async (mounted: ConsolePortsMount, email: string, subject: string) =>
  (await mounted.outbox.to(email)).filter((mail) => mail.subject === subject)

/** The operator's reset mail to the account `id` names, asked from `from`, as a spec compares it. */
const resetting = async (mounted: ConsolePortsMount, id: string, from?: string) =>
  outcomeOf(
    await sendAccountReset(mounted.ports)(
      from === undefined ? mounted.asker : askerOf(mounted.operator, from),
      { id },
    ),
  )

describe('sendAccountReset', () => {
  it("sends the account's email its reset link, in the account's language, which sets a new password", async () => {
    const mounted = await consolePortsOnMount()
    const { user } = await signUpOn(mounted.auth, BOB, deviceHeaders('desk'), { locale: 'es' })
    const bob = await mounted.identityOf(user.email)

    expect(await resetting(mounted, bob)).toEqual({ ok: undefined })

    const mail = await mounted.outbox.next(BOB, 1)
    const link = new URL(/https?:\/\/\S+/.exec(mail.text)?.[0] ?? expect.unreachable('a link'))

    expect(mail.subject).toBe(RESET_SUBJECT.es)
    expect(link.origin + link.pathname).toBe('http://localhost/reset-password')
    expect(
      (
        await mounted.route(
          postTo('/auth/reset-password', { token: linkToken(mail), password: 'New-pass-word-2' }),
          ELSEWHERE,
        )
      )?.status,
    ).toBe(200)
  })

  it('takes three reset mails of an email within a quarter of an hour, each link replacing the ones before; the fourth is rate-limited and sends nothing', async () => {
    const mounted = await consolePortsOnMount()
    const bob = await signedInOn(mounted, BOB, ['desk'])

    for (let n = 1; n <= 3; n += 1) {
      expect(await resetting(mounted, bob.identity)).toEqual({ ok: undefined })
      await mounted.outbox.next(BOB, n)
    }

    // The email's own allowance is spent, whichever address asks.
    expect(await resetting(mounted, bob.identity, ELSEWHERE)).toEqual({ rateLimited: 900 })

    const links = (await mailsTitled(mounted, BOB, RESET_SUBJECT.en)).map(linkToken)
    const setWith = async (token: string | undefined) =>
      mounted.route(
        postTo('/auth/reset-password', { token, password: 'New-pass-word-2' }),
        ELSEWHERE,
      )

    expect(links).toHaveLength(3)
    expect((await setWith(links[0]))?.status).toBe(401)
    expect((await setWith(links[2]))?.status).toBe(200)
  })

  it("charges the email the account has once its turn came: a change confirmed while the reset waited spends the new email's allowance, mails nobody and leaves the old email's untouched", async () => {
    const mounted = await consolePortsOnMount()
    const bob = await signedInOn(mounted, BOB, ['desk'])

    expect(
      outcomeOf(
        await changeAccountEmail(mounted.ports)(mounted.asker, {
          id: bob.identity,
          email: NEW_EMAIL,
        }),
      ),
    ).toEqual({ ok: undefined })

    const confirmation = linkToken(await mounted.outbox.next(NEW_EMAIL))

    // The new email's three reset mails are spent, by requests for it while it had no account.
    for (let n = 0; n < 3; n += 1) {
      expect(mounted.limits.resetMail(ELSEWHERE, NEW_EMAIL).allowed).toBe(true)
    }

    const release = await holdTurn(mounted.turns, bob.identity)
    const asked = turnsAsked(mounted.turns)
    // The confirmation asks for the account's turn first, the operator's reset after it.
    const confirming = mounted.route(
      postTo('/auth/confirm-email', { token: confirmation }),
      ELSEWHERE,
    )

    await vi.waitFor(() => expect(asked(bob.identity)).toBe(1))

    const reset = resetting(mounted, bob.identity)

    await vi.waitFor(() => expect(asked(bob.identity)).toBe(2))
    release()

    expect((await confirming)?.status).toBe(200)
    expect(await reset).toEqual({ rateLimited: 900 })
    expect(await mailsTitled(mounted, NEW_EMAIL, RESET_SUBJECT.en)).toEqual([])
    expect(await mailsTitled(mounted, BOB, RESET_SUBJECT.en)).toEqual([])

    // The old email kept its three reset mails.
    for (let n = 0; n < 3; n += 1) {
      expect(mounted.limits.resetMail(ELSEWHERE, BOB).allowed).toBe(true)
    }

    expect(mounted.limits.resetMail(ELSEWHERE, BOB).allowed).toBe(false)
  })

  it("asks for the mail in the account's turn, then in its email's, as the account's own request takes it", async () => {
    const mounted = await consolePortsOnMount()
    const bob = await signedInOn(mounted, BOB, ['desk'])
    const release = await holdTurn(mounted.turns, BOB)
    const asked = turnsAsked(mounted.turns)
    const reset = resetting(mounted, bob.identity)

    await vi.waitFor(() => expect(asked(BOB)).toBe(1))
    expect(asked(bob.identity)).toBe(1)
    expect(await mailsTitled(mounted, BOB, RESET_SUBJECT.en)).toEqual([])

    release()

    expect(await reset).toEqual({ ok: undefined })
    await mounted.outbox.next(BOB, 1)
  })

  it('answers the failure of a reset mail Better Auth refused', async () => {
    const mounted = await consolePortsOnMount({
      passwords: () => ({ requestReset: () => okAsync('refused' as const) }),
    })
    const bob = await signedInOn(mounted, BOB, ['desk'])
    const reset = await sendAccountReset(mounted.ports)(mounted.asker, { id: bob.identity })

    expect(outcomeOf(reset)).toEqual({ failed: 'data:WRITE_REJECTED' })
    expect(reset._unsafeUnwrapErr()).toEqual({
      code: 'data:WRITE_REJECTED',
      message: 'the reset mail of an account was refused',
    })
  })

  it('answers account-gone for an id no account has, and for an id of another form', async () => {
    const mounted = await consolePortsOnMount()

    for (const id of [identityIdFactory.create(), 'nonsense']) {
      expect(await resetting(mounted, id)).toEqual({ refused: 'account-gone' })
    }
  })

  it('answers account-gone for an account removed while it waited for its turn, sending nothing', async () => {
    const mounted = await consolePortsOnMount()

    // Bob signed up and never opened his link: the job of his verification mail is queued.
    await mounted.auth.api.signUpEmail({
      body: { name: 'Bob', email: BOB, password: PASSWORD, locale: 'en' },
      headers: deviceHeaders('tablet'),
    })
    await mounted.outbox.next(BOB)

    const bob = await mounted.identityOf(BOB)
    const release = await holdTurn(mounted.turns, bob)
    const asked = turnsAsked(mounted.turns)
    const reset = resetting(mounted, bob)

    await vi.waitFor(() => expect(asked(bob)).toBe(1))
    ;(await mounted.teardown.remove(bob))._unsafeUnwrap()
    release()

    expect(await reset).toEqual({ refused: 'account-gone' })
    // The teardown took the job of the account's verification mail, and nothing was queued.
    expect(await mounted.outbox.to(BOB)).toEqual([])
  })
})
