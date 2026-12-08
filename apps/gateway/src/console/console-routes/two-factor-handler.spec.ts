import { errAsync } from 'neverthrow'
import { describe, expect, it } from 'vitest'

import { dataError } from '@workspace/data'
import { passkeyIdFactory, two_factorIdFactory } from '@workspace/ids'
import { CONTRACT_VALUES } from '@workspace/kernel'
import { CLOSE } from '@workspace/replica/protocol'

import { sessionStates } from '../../auth/__fixtures__/account-ban'
import { deviceHeaders } from '../../auth/__fixtures__/auth-instance'
import passkeyRegistrationsStatement from '../../auth/__fixtures__/passkey-registrations.surql'
import passkeyRowStatement from '../../auth/__fixtures__/passkey-row.surql'
import { type SecondFactor, secondFactorOn, stateOf } from '../../auth/__fixtures__/second-factor'
import { afterEnding, HELLO_TIMINGS, signInWindow } from '../../auth/__fixtures__/sign-in-window'
import { expiredThenRevoked } from '../../auth/__fixtures__/stale-session'
import twoFactorChallengeRowsStatement from '../../auth/__fixtures__/two-factor-challenge-rows.surql'
import {
  answered,
  codeStep,
  passwordStep,
  tokenOf,
} from '../../auth/auth-handler/__fixtures__/code-step'
import {
  liveSession,
  PASSWORD,
  type SignedInAccount,
  signedInOn,
  signInRequest,
  turnsAsked,
  welcomed,
} from '../../auth/auth-handler/__fixtures__/mount'
import { TwoFactorRows } from '../../auth/two-factor-rows'
import { type ConsoleMount, consoleOnMount } from '../__fixtures__/console-mount'
import sessionUpdateRefuseStatement from '../__fixtures__/session-update-refuse.surql'
import twoFactorFlagStatement from '../__fixtures__/two-factor-flag.surql'

/** The account whose second factor the operator resets. */
const BOB = 'bob@example.test'

/** Another account with a second factor of its own. */
const CAT = 'cat@example.test'

/** The most characters an id has, as the contract says it. */
const { maxLength: MAX_ID } = CONTRACT_VALUES.id

/** A client address the account's own sign-ins come from, which the operator's never charges. */
const ELSEWHERE = '203.0.113.20'

/** The subject of the notice of a reset second factor, in English. */
const NOTICE = 'The second factor of your Perch account was turned off'

/** The front's screen the notice links to, under the fixture's origin. */
const FORGOT_PASSWORD = '/forgot-password'

/** The passkeys of `identity` and its passkeys' pending registrations. */
async function passkeysOf(mounted: ConsoleMount, identity: string) {
  const [state] = await mounted.local.db.query<[{ passkeys: unknown[]; registrations: unknown[] }]>(
    passkeyRegistrationsStatement,
    { identity },
  )

  return state
}

/** The identifiers of every row of a pending two-factor challenge. */
async function challengeRows(mounted: ConsoleMount): Promise<unknown[]> {
  const [rows] = await mounted.local.db.query<[unknown[]]>(twoFactorChallengeRowsStatement)

  return rows
}

/**
 * Bob signed in on his desk and his phone, his second factor turned on from the desk, with a
 * passkey, a passkey's pending registration and a sign-in on a third device waiting for its code,
 * whose password step went through the gateway's own route. Answers bob, the factor, the key of
 * the two-factor row the card shows, that sign-in's challenge, and the socket each of his desk and
 * phone holds.
 */
async function bobWithEverything(mounted: ConsoleMount) {
  const bob = await signedInOn(mounted, BOB, ['desk', 'phone'])
  const factor = await secondFactorOn(mounted.auth, 'desk', bob.tokens.get('desk') ?? '')
  // Better Auth's confirmation of the code gave the desk a new session (the gateway's own routes
  // never do): the desk says hello again with it, and its new socket takes the older one's place.
  const deskSocket =
    welcomed(
      mounted.registry,
      bob.identity,
      'desk',
      await liveSession(mounted.sessions, factor.token),
    ) ?? expect.unreachable('a socket welcomed')

  mounted.registry.supersede(bob.identity, 'desk', deskSocket)

  const desk = deviceHeaders('desk')

  desk.set('authorization', `Bearer ${factor.token}`)
  await mounted.auth.api.generatePasskeyRegistrationOptions({ headers: desk })
  await mounted.local.db.query(passkeyRowStatement, {
    key: passkeyIdFactory.create(),
    identity: bob.identity,
  })

  const challenge = await passwordStep(mounted, 'kiosk', ELSEWHERE, BOB)

  const shown = (await mounted.card(bob.identity))?.twoFactor

  if (shown === undefined) {
    return expect.unreachable('the card shows the second factor that is on')
  }

  const sockets = new Map([
    ['desk', deskSocket],
    ['phone', bob.sockets.get('phone') ?? expect.unreachable('a socket welcomed')],
  ])

  return { bob, factor, shown, challenge, sockets }
}

/** Whether the session of each of `devices` of `account` (by its tokens, `factor`'s for the desk) is live. */
async function liveOn(
  mounted: ConsoleMount,
  account: SignedInAccount,
  factor: SecondFactor,
  devices: readonly string[],
) {
  const tokenOf = (device: string) =>
    device === 'desk' ? factor.token : (account.tokens.get(device) ?? '')

  return Promise.all(
    devices.map(async (device) => (await mounted.sessions.read(tokenOf(device))).kind),
  )
}

describe('consoleRoutes: POST /console/accounts/:id/two-factor', () => {
  it('resets the factor the card showed in one step: off with its codes, every passkey and pending registration gone, the waiting code step ended, every session revoked, then the sockets close 4001 and the notice goes', async () => {
    const mounted = await consoleOnMount()
    const { bob, factor, shown, challenge, sockets } = await bobWithEverything(mounted)
    const before = await passkeysOf(mounted, bob.identity)
    const signedInSessions = await Promise.all(
      [factor.token, bob.tokens.get('phone') ?? ''].map((token) =>
        liveSession(mounted.sessions, token),
      ),
    )

    expect(before.passkeys).toHaveLength(1)
    expect(before.registrations).toHaveLength(1)
    expect(await challengeRows(mounted)).not.toEqual([])

    mounted.closes.splice(0)

    expect(await mounted.act(bob.identity, 'two-factor', { factor: shown })).toEqual({
      status: 204,
      body: undefined,
      retryAfter: null,
    })
    expect(await stateOf(mounted, bob.identity)).toEqual({ enabled: false, rows: [] })
    expect(await passkeysOf(mounted, bob.identity)).toEqual({ passkeys: [], registrations: [] })
    expect(await challengeRows(mounted)).toEqual([])
    expect(await liveOn(mounted, bob, factor, ['desk', 'phone'])).toEqual(['none', 'none'])

    const signedIn = [factor.token, bob.tokens.get('phone')]

    expect(
      (await sessionStates(mounted.local, bob.identity))
        .filter((row) => signedIn.includes(row.token))
        .map((row) => row.ended_reason),
    ).toEqual(['revoked', 'revoked'])
    // The sign-in that waited for its code starts again from the password.
    expect(
      await answered(
        await mounted.route(codeStep(challenge, '123456', 'kiosk', { email: BOB }), ELSEWHERE),
      ),
    ).toEqual({ status: 401, body: { code: 'code-expired' } })
    expect(mounted.closes).toEqual([[bob.identity, expect.any(Array), CLOSE.revoked]])
    expect([...(mounted.closes[0]?.[1] ?? [])].sort()).toEqual(signedInSessions.sort())

    for (const device of ['desk', 'phone']) {
      expect(sockets.get(device)?.ended).toEqual([CLOSE.revoked])
    }

    expect((await mounted.card(bob.identity))?.twoFactor).toBeUndefined()

    const notice = await mounted.outbox.next(BOB, 1)

    expect(notice.subject).toBe(NOTICE)
    expect(notice.text).toContain(FORGOT_PASSWORD)
    expect(notice.text).not.toContain('token=')
    expect(mounted.consoleFailures).toEqual([])
  })

  it('leaves the next sign-in by password asking no code: it signs the device in at once', async () => {
    const mounted = await consoleOnMount()
    const { bob, shown } = await bobWithEverything(mounted)

    expect((await mounted.act(bob.identity, 'two-factor', { factor: shown })).status).toBe(204)

    const signedIn = await answered(
      await mounted.route(signInRequest(BOB, PASSWORD, 'laptop'), ELSEWHERE),
    )

    expect(signedIn.status).toBe(200)
    expect(signedIn.body).not.toHaveProperty('secondFactor')
    expect((await mounted.sessions.read(tokenOf(signedIn.body))).kind).toBe('session')
  })

  it('answers 409 two-factor-changed to a factor that is no longer the one the card showed: turned off and on anew, nothing changed or sent', async () => {
    const mounted = await consoleOnMount()
    const { bob, factor, shown } = await bobWithEverything(mounted)

    ;(await new TwoFactorRows(mounted.local).disable(bob.identity))._unsafeUnwrap()

    const again = await secondFactorOn(mounted.auth, 'desk', factor.token)
    const renewed = (await mounted.card(bob.identity))?.twoFactor

    expect(renewed).toBeDefined()
    expect(renewed).not.toBe(shown)

    mounted.closes.splice(0)

    expect(await mounted.act(bob.identity, 'two-factor', { factor: shown })).toEqual({
      status: 409,
      body: { code: 'two-factor-changed' },
      retryAfter: null,
    })
    expect((await stateOf(mounted, bob.identity)).enabled).toBe(true)
    expect((await mounted.card(bob.identity))?.twoFactor).toBe(renewed)
    expect((await passkeysOf(mounted, bob.identity)).passkeys).toHaveLength(1)
    expect(await liveOn(mounted, bob, again, ['desk', 'phone'])).toEqual(['session', 'session'])
    expect(mounted.closes).toEqual([])
    expect(await mounted.outbox.to(BOB)).toHaveLength(1)
  })

  it('answers 409 two-factor-changed to an account whose factor is off, its passkeys and sessions kept', async () => {
    const mounted = await consoleOnMount()
    const bob = await signedInOn(mounted, BOB, ['desk'])

    await mounted.local.db.query(passkeyRowStatement, {
      key: passkeyIdFactory.create(),
      identity: bob.identity,
    })

    expect(await mounted.card(bob.identity)).not.toHaveProperty('twoFactor')
    expect(
      await mounted.act(bob.identity, 'two-factor', { factor: two_factorIdFactory.create() }),
    ).toMatchObject({ status: 409, body: { code: 'two-factor-changed' } })
    expect((await passkeysOf(mounted, bob.identity)).passkeys).toHaveLength(1)
    expect((await mounted.sessions.read(bob.tokens.get('desk') ?? '')).kind).toBe('session')
    expect(await mounted.outbox.to(BOB)).toHaveLength(1)
  })

  it('shows no factor on the card for a key still waiting for its code, and resets none', async () => {
    const mounted = await consoleOnMount()
    const bob = await signedInOn(mounted, BOB, ['desk'])
    const desk = deviceHeaders('desk')

    desk.set('authorization', `Bearer ${bob.tokens.get('desk') ?? ''}`)
    await mounted.auth.api.enableTwoFactor({ body: { password: PASSWORD }, headers: desk })

    const { rows } = await stateOf(mounted, bob.identity)
    const [pending] = rows

    expect(pending?.verified).toBe(false)
    expect(await mounted.card(bob.identity)).not.toHaveProperty('twoFactor')
    expect(
      await mounted.act(bob.identity, 'two-factor', { factor: pending?.id ?? '' }),
    ).toMatchObject({ status: 409, body: { code: 'two-factor-changed' } })
  })

  it('answers 409 two-factor-changed to a factor of another form, which names none of the account', async () => {
    const mounted = await consoleOnMount()
    const { bob } = await bobWithEverything(mounted)

    expect(await mounted.act(bob.identity, 'two-factor', { factor: bob.identity })).toMatchObject({
      status: 409,
      body: { code: 'two-factor-changed' },
    })
    expect((await stateOf(mounted, bob.identity)).enabled).toBe(true)
  })

  it('shows no factor and resets none while the flag is on over a key no code confirmed', async () => {
    const mounted = await consoleOnMount()
    const bob = await signedInOn(mounted, BOB, ['desk'])
    const desk = deviceHeaders('desk')

    desk.set('authorization', `Bearer ${bob.tokens.get('desk') ?? ''}`)
    await mounted.auth.api.enableTwoFactor({ body: { password: PASSWORD }, headers: desk })
    await mounted.local.db.query(twoFactorFlagStatement, { identity: bob.identity, enabled: true })

    const { enabled, rows } = await stateOf(mounted, bob.identity)
    const [pending] = rows

    expect(enabled).toBe(true)
    expect(pending?.verified).toBe(false)
    expect(await mounted.card(bob.identity)).not.toHaveProperty('twoFactor')
    expect(
      await mounted.act(bob.identity, 'two-factor', { factor: pending?.id ?? '' }),
    ).toMatchObject({ status: 409, body: { code: 'two-factor-changed' } })
    expect((await stateOf(mounted, bob.identity)).rows).toHaveLength(1)
  })

  it('shows no factor and resets none while the flag is off over a confirmed row', async () => {
    const mounted = await consoleOnMount()
    const bob = await signedInOn(mounted, BOB, ['desk'])

    await secondFactorOn(mounted.auth, 'desk', bob.tokens.get('desk') ?? '')

    const shown = (await mounted.card(bob.identity))?.twoFactor ?? ''

    expect(shown).not.toBe('')

    await mounted.local.db.query(twoFactorFlagStatement, { identity: bob.identity, enabled: false })

    expect(await mounted.card(bob.identity)).not.toHaveProperty('twoFactor')
    expect(await mounted.act(bob.identity, 'two-factor', { factor: shown })).toMatchObject({
      status: 409,
      body: { code: 'two-factor-changed' },
    })
    expect((await stateOf(mounted, bob.identity)).rows).toHaveLength(1)
  })

  it("answers 409 two-factor-changed to another account's factor, neither account changed", async () => {
    const mounted = await consoleOnMount()
    const { bob, shown: bobs } = await bobWithEverything(mounted)
    const cat = await signedInOn(mounted, CAT, ['tablet'])

    await secondFactorOn(mounted.auth, 'tablet', cat.tokens.get('tablet') ?? '')

    const cats = (await mounted.card(cat.identity))?.twoFactor ?? ''

    expect(cats).not.toBe('')
    expect(await mounted.act(bob.identity, 'two-factor', { factor: cats })).toMatchObject({
      status: 409,
      body: { code: 'two-factor-changed' },
    })
    expect((await mounted.card(bob.identity))?.twoFactor).toBe(bobs)
    expect((await mounted.card(cat.identity))?.twoFactor).toBe(cats)
    expect((await passkeysOf(mounted, bob.identity)).passkeys).toHaveLength(1)
  })

  it('undoes the whole reset when its last write fails: everything stays, nothing closes and nothing is sent', async () => {
    const mounted = await consoleOnMount()
    const { bob, factor, shown } = await bobWithEverything(mounted)
    const before = {
      state: await stateOf(mounted, bob.identity),
      passkeys: await passkeysOf(mounted, bob.identity),
      challenges: await challengeRows(mounted),
    }
    const mails = (await mounted.outbox.to(BOB)).length

    mounted.closes.splice(0)
    // The reset's last write, the end of the sessions, is refused, after every other one ran.
    await mounted.local.db.query(sessionUpdateRefuseStatement)

    expect(await mounted.act(bob.identity, 'two-factor', { factor: shown })).toMatchObject({
      status: 500,
      body: { code: 'internal' },
    })
    expect(await stateOf(mounted, bob.identity)).toEqual(before.state)
    expect(await passkeysOf(mounted, bob.identity)).toEqual(before.passkeys)
    expect(await challengeRows(mounted)).toEqual(before.challenges)
    expect(
      (await sessionStates(mounted.local, bob.identity))
        .filter((row) => [factor.token, bob.tokens.get('phone')].includes(row.token))
        .map((row) => row.ended_reason),
    ).toEqual([undefined, undefined])
    expect(mounted.closes).toEqual([])
    expect(await mounted.outbox.to(BOB)).toHaveLength(mails)
    expect(mounted.consoleFailures).toHaveLength(1)
    expect(mounted.consoleFailures[0]?.message).toContain('could not be reset')
  })

  it('closes the sockets only once the reset committed, its notice queued with the reset', async () => {
    const atClose: unknown[] = []
    let readAt: ((identity: string) => Promise<unknown>) | undefined
    const mounted = await consoleOnMount({
      connections: (real) => ({
        close: (identity, device, code) => real.close(identity, device, code),
        mark: () => real.mark(),
        closeEnded: async (identity, mark, sessions, code) => {
          atClose.push(await readAt?.(identity))

          return real.closeEnded(identity, mark, sessions, code)
        },
      }),
    })

    readAt = async (identity) => ({
      state: await stateOf(mounted, identity),
      passkeys: (await passkeysOf(mounted, identity)).passkeys,
    })

    const { bob, shown } = await bobWithEverything(mounted)

    mounted.steps.splice(0)
    atClose.splice(0)

    expect((await mounted.act(bob.identity, 'two-factor', { factor: shown })).status).toBe(204)
    expect(atClose).toEqual([{ state: { enabled: false, rows: [] }, passkeys: [] }])
    expect(mounted.steps).toEqual(['two-factor-removed notice', `sockets closed ${CLOSE.revoked}`])
    expect(
      (await mounted.outbox.queued()).filter(
        (queued) => queued.mail.template === 'two-factor-removed',
      ),
    ).toEqual([expect.objectContaining({ identity: bob.identity })])
  })

  it("answers 409 own-account to the operator's own account before its turn, changing nothing", async () => {
    const mounted = await consoleOnMount()
    const { operator } = mounted
    const factor = await secondFactorOn(mounted.auth, operator.device, operator.token)
    const shown = (await mounted.card(operator.identity))?.twoFactor ?? ''
    const own = { ...operator, token: factor.token }
    const asked = turnsAsked(mounted.turns)

    expect(
      await mounted.act(operator.identity, 'two-factor', { factor: shown }, own),
    ).toMatchObject({ status: 409, body: { code: 'own-account' } })
    expect(asked(operator.identity)).toBe(0)
    expect((await stateOf(mounted, operator.identity)).enabled).toBe(true)
    expect((await mounted.sessions.read(factor.token)).kind).toBe('session')
  })

  it.each([
    { name: 'no body', body: undefined },
    { name: 'a body with no factor', body: {} },
    { name: 'an empty factor', body: { factor: '' } },
    { name: 'a factor past the length of an id', body: { factor: 'x'.repeat(MAX_ID + 1) } },
    { name: 'a body that is not JSON', body: 'not json' },
  ])('answers 400 bad-request to $name, resetting nothing', async ({ body }) => {
    const mounted = await consoleOnMount()
    const { bob } = await bobWithEverything(mounted)

    expect(await mounted.act(bob.identity, 'two-factor', body)).toMatchObject({
      status: 400,
      body: { code: 'bad-request' },
    })
    expect((await stateOf(mounted, bob.identity)).enabled).toBe(true)
  })

  it('answers 404 account-gone to an id no account has', async () => {
    const mounted = await consoleOnMount()

    expect(
      await mounted.act('idn_00000000000000000000000000', 'two-factor', {
        factor: two_factorIdFactory.create(),
      }),
    ).toMatchObject({ status: 404, body: { code: 'account-gone' } })
    expect(
      await mounted.act('no-identity', 'two-factor', { factor: two_factorIdFactory.create() }),
    ).toMatchObject({ status: 404, body: { code: 'account-gone' } })
  })

  it('answers 500 internal to a reset that failed, which onFailure hears, and closes and sends nothing', async () => {
    const error = dataError('data:WRITE_FAILED', 'the directory is gone')
    const mounted = await consoleOnMount({ twoFactors: () => ({ reset: () => errAsync(error) }) })
    const { bob, shown } = await bobWithEverything(mounted)

    mounted.closes.splice(0)

    expect(await mounted.act(bob.identity, 'two-factor', { factor: shown })).toMatchObject({
      status: 500,
      body: { code: 'internal' },
    })
    expect(mounted.closes).toEqual([])
    expect(await mounted.outbox.to(BOB)).toHaveLength(1)
    expect(mounted.consoleFailures).toEqual([error])
  })
})

describe("consoleRoutes: POST /console/accounts/:id/two-factor, beside the account's own sign-ins", () => {
  it.each(HELLO_TIMINGS)(
    'keeps the socket of a device signed in between the reset and its close, its hello %s',
    async (timing) => {
      let during = (): Promise<void> => Promise.resolve()
      const mounted = await consoleOnMount({
        twoFactors: (real) => ({
          reset: afterEnding(
            (identity, factor, notice) => real.reset(identity, factor, notice),
            () => during(),
          ),
        }),
      })
      const { bob, shown, sockets } = await bobWithEverything(mounted)
      const window = signInWindow({
        registry: mounted.registry,
        sessions: mounted.sessions,
        identity: bob.identity,
        device: 'tablet',
        timing,
        // The reset turned the factor off: the password alone signs the tablet in.
        signIn: async () => {
          const answer = await answered(
            await mounted.route(signInRequest(BOB, PASSWORD, 'tablet'), ELSEWHERE),
          )

          expect(answer.status).toBe(200)

          return tokenOf(answer.body)
        },
      })

      during = window.during

      expect((await mounted.act(bob.identity, 'two-factor', { factor: shown })).status).toBe(204)
      expect(['desk', 'phone'].map((device) => sockets.get(device)?.ended)).toEqual([
        [CLOSE.revoked],
        [CLOSE.revoked],
      ])

      const kept = window.socket()

      expect(kept?.ended).toEqual([])
      expect(mounted.registry.forIdentity(bob.identity)).toEqual([kept])
      expect((await mounted.sessions.read(window.token())).kind).toBe('session')
      expect(mounted.consoleFailures).toEqual([])
    },
  )

  it('closes 4001 a socket whose session ended before the reset, a device signed in between it and its close keeping its own', async () => {
    let during = (): Promise<void> => Promise.resolve()
    const mounted = await consoleOnMount({
      twoFactors: (real) => ({
        reset: afterEnding(
          (identity, factor, notice) => real.reset(identity, factor, notice),
          () => during(),
        ),
      }),
    })
    const { bob, shown, sockets } = await bobWithEverything(mounted)

    await expiredThenRevoked(
      mounted.local,
      mounted.sessions,
      mounted.clock,
      bob.identity,
      bob.tokens.get('phone') ?? '',
    )
    expect(sockets.get('phone')?.ended).toEqual([])

    const window = signInWindow({
      registry: mounted.registry,
      sessions: mounted.sessions,
      identity: bob.identity,
      device: 'tablet',
      timing: 'registered before the close',
      signIn: async () => {
        const answer = await answered(
          await mounted.route(signInRequest(BOB, PASSWORD, 'tablet'), ELSEWHERE),
        )

        expect(answer.status).toBe(200)

        return tokenOf(answer.body)
      },
    })

    during = window.during

    expect((await mounted.act(bob.identity, 'two-factor', { factor: shown })).status).toBe(204)
    expect(['desk', 'phone'].map((device) => sockets.get(device)?.ended)).toEqual([
      [CLOSE.revoked],
      [CLOSE.revoked],
    ])

    const kept = window.socket()

    expect(kept?.ended).toEqual([])
    expect(mounted.registry.forIdentity(bob.identity)).toEqual([kept])
  })

  it('closes 4001 the sockets of the sessions it ended, a hello that read one before the close refused', async () => {
    const mounted = await consoleOnMount()
    const { bob, shown, sockets } = await bobWithEverything(mounted)
    // The phone's hello is under way again: it read the epoch and its session, live, before the
    // reset.
    const phoneHello = mounted.registry.epoch()
    const phoneSession = await liveSession(mounted.sessions, bob.tokens.get('phone') ?? '')

    expect((await mounted.act(bob.identity, 'two-factor', { factor: shown })).status).toBe(204)
    expect(sockets.get('desk')?.ended).toEqual([CLOSE.revoked])
    expect(welcomed(mounted.registry, bob.identity, 'phone', phoneSession, phoneHello)).toBe(
      undefined,
    )
    expect(mounted.registry.forIdentity(bob.identity)).toEqual([])
  })
})
