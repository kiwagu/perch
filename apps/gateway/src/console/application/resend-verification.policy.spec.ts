import { describe, expect, it, vi } from 'vitest'

import { type IdentityId, identityIdFactory } from '@workspace/ids'
import { z } from '@workspace/zod'

import { deviceHeaders } from '../../auth/__fixtures__/auth-instance'
import {
  holdTurn,
  PASSWORD,
  signedInOn,
  turnsAsked,
  verifyRequest,
} from '../../auth/auth-handler/__fixtures__/mount'
import { linkToken } from '../../mail/__fixtures__/outbox'
import {
  askerOf,
  type ConsolePortsMount,
  consolePortsOnMount,
  outcomeOf,
} from '../__fixtures__/console-ports'

import { resendAccountVerification } from './resend-verification.policy'

/** The account the operator acts on. */
const BOB = 'bob@example.test'

/** What a verification that signs a device in answers. */
const signedInAnswer = z.object({ token: z.string().min(1), user: z.object({ id: z.string() }) })

/** Another client address, which nothing the operator asks charges. */
const ELSEWHERE = '203.0.113.20'

/** The subject of the verification mail. */
const VERIFY_SUBJECT = 'Confirm your email for Perch'

/** The mails to `email` whose subject is `subject`. */
const mailsTitled = async (mounted: ConsolePortsMount, email: string, subject: string) =>
  (await mounted.outbox.to(email)).filter((mail) => mail.subject === subject)

/** Bob signed up and never opened his link: his email is not verified, and he holds no session. */
async function unverifiedBob(mounted: ConsolePortsMount): Promise<IdentityId> {
  await mounted.auth.api.signUpEmail({
    body: { name: 'Bob', email: BOB, password: PASSWORD, locale: 'en' },
    headers: deviceHeaders('tablet'),
  })
  // His sign-up's own mail.
  await mounted.outbox.next(BOB)

  return mounted.identityOf(BOB)
}

/** The operator's resend of the verification mail of the account `id` names, asked from `from`. */
const resending = async (mounted: ConsolePortsMount, id: string, from?: string) =>
  outcomeOf(
    await resendAccountVerification(mounted.ports)(
      from === undefined ? mounted.asker : askerOf(mounted.operator, from),
      { id },
    ),
  )

describe('resendAccountVerification', () => {
  it('sends an account whose email is not verified its verification link again, which verifies it and signs the device in', async () => {
    const mounted = await consolePortsOnMount()
    const bob = await unverifiedBob(mounted)

    expect(await resending(mounted, bob)).toEqual({ ok: undefined })

    const mail = await mounted.outbox.next(BOB, 1)

    expect(mail.subject).toBe(VERIFY_SUBJECT)

    const verified = await mounted.route(verifyRequest(linkToken(mail), 'tablet'), ELSEWHERE)

    expect(verified?.status).toBe(200)

    const { token, user } = signedInAnswer.parse(await verified?.json())

    expect(user.id).toBe(bob)
    expect((await mounted.sessions.read(token)).kind).toBe('session')
    expect((await mounted.card(bob))?.emailVerified).toBe(true)
  })

  it("asks Better Auth with the email alone, without the operator's credentials", async () => {
    const asked: Array<Promise<unknown>> = []
    const mounted = await consolePortsOnMount({
      handler: (handle) => (request) => {
        const { pathname } = new URL(request.url)

        asked.push(
          request
            .clone()
            .json()
            .then((body: unknown) => ({
              pathname,
              method: request.method,
              authorization: request.headers.get('authorization'),
              cookie: request.headers.get('cookie'),
              body,
            })),
        )

        return handle(request)
      },
    })
    const bob = await unverifiedBob(mounted)

    expect(await resending(mounted, bob)).toEqual({ ok: undefined })
    expect(await Promise.all(asked)).toEqual([
      {
        pathname: '/backend/auth/send-verification-email',
        method: 'POST',
        authorization: null,
        cookie: null,
        body: { email: BOB },
      },
    ])
  })

  it('refuses verified-before an account whose email is verified, sending nothing', async () => {
    const mounted = await consolePortsOnMount()
    const bob = await signedInOn(mounted, BOB, ['desk'])

    expect(await resending(mounted, bob.identity)).toEqual({ refused: 'verified-before' })
    expect(await mounted.outbox.to(BOB)).toHaveLength(1)
  })

  it('takes three verification mails of an email within a quarter of an hour; the fourth is rate-limited and sends nothing', async () => {
    const mounted = await consolePortsOnMount()
    const bob = await unverifiedBob(mounted)

    for (let n = 1; n <= 3; n += 1) {
      expect(await resending(mounted, bob)).toEqual({ ok: undefined })
      await mounted.outbox.next(BOB, n)
    }

    expect(await resending(mounted, bob, ELSEWHERE)).toEqual({ rateLimited: 900 })
    expect(await mailsTitled(mounted, BOB, VERIFY_SUBJECT)).toHaveLength(4)
  }, 15_000)

  it.each([
    {
      what: 'answers another status than 200',
      answer: () => Promise.resolve(Response.json({ code: 'FAILED' }, { status: 400 })),
    },
    {
      what: 'rejects instead of answering',
      answer: () => Promise.reject(new Error('Better Auth failed')),
    },
  ])('answers the failure when Better Auth $what', async ({ answer }) => {
    const mounted = await consolePortsOnMount({
      handler: (handle) => (request) =>
        new URL(request.url).pathname.endsWith('/send-verification-email')
          ? answer()
          : handle(request),
    })
    const bob = await unverifiedBob(mounted)

    expect(await resending(mounted, bob)).toEqual({ failed: 'data:WRITE_FAILED' })
  })

  it('answers account-gone for an id no account has, and for an id of another form', async () => {
    const mounted = await consolePortsOnMount()

    for (const id of [identityIdFactory.create(), 'nonsense']) {
      expect(await resending(mounted, id)).toEqual({ refused: 'account-gone' })
    }
  })

  it('answers account-gone for an account removed while it waited for its turn, sending nothing', async () => {
    const mounted = await consolePortsOnMount()
    const bob = await unverifiedBob(mounted)
    const release = await holdTurn(mounted.turns, bob)
    const asked = turnsAsked(mounted.turns)
    const resend = resending(mounted, bob)

    await vi.waitFor(() => expect(asked(bob)).toBe(1))
    ;(await mounted.teardown.remove(bob))._unsafeUnwrap()
    release()

    expect(await resend).toEqual({ refused: 'account-gone' })
    // The teardown took the job of the account's verification mail, and nothing was queued.
    expect(await mounted.outbox.to(BOB)).toEqual([])
  })
})
