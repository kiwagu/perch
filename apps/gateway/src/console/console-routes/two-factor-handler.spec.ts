import { errAsync } from 'neverthrow'
import { describe, expect, it } from 'vitest'

import { dataError } from '@workspace/data'
import { passkeyIdFactory, two_factorIdFactory } from '@workspace/ids'
import { CONTRACT_VALUES } from '@workspace/kernel'
import { CLOSE } from '@workspace/replica/protocol'

import { deviceHeaders } from '../../auth/__fixtures__/auth-instance'
import passkeyRegistrationsStatement from '../../auth/__fixtures__/passkey-registrations.surql'
import passkeyRowStatement from '../../auth/__fixtures__/passkey-row.surql'
import {
  passwordStepRequest,
  type SecondFactor,
  secondFactorOn,
  stateOf,
} from '../../auth/__fixtures__/second-factor'
import twoFactorChallengeRowsStatement from '../../auth/__fixtures__/two-factor-challenge-rows.surql'
import {
  PASSWORD,
  type SignedInAccount,
  signedInOn,
} from '../../auth/auth-handler/__fixtures__/mount'
import { TwoFactorRows } from '../../auth/two-factor-rows'
import { type ConsoleMount, consoleOnMount } from '../__fixtures__/console-mount'

/** The account whose second factor the operator resets. */
const BOB = 'bob@example.test'

/** The most characters an id has, as the contract says it. */
const { maxLength: MAX_ID } = CONTRACT_VALUES.id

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
 * passkey, a passkey's pending registration and a sign-in on a third device waiting for its code.
 * Answers bob, the factor, and the key of the two-factor row the card shows.
 */
async function bobWithEverything(mounted: ConsoleMount) {
  const bob = await signedInOn(mounted, BOB, ['desk', 'phone'])
  const factor = await secondFactorOn(mounted.auth, 'desk', bob.tokens.get('desk') ?? '')
  const desk = deviceHeaders('desk')

  desk.set('authorization', `Bearer ${factor.token}`)
  await mounted.auth.api.generatePasskeyRegistrationOptions({ headers: desk })
  await mounted.local.db.query(passkeyRowStatement, {
    key: passkeyIdFactory.create(),
    identity: bob.identity,
  })
  expect((await mounted.auth.handler(passwordStepRequest(BOB, PASSWORD, 'kiosk'))).status).toBe(200)

  const shown = (await mounted.card(bob.identity))?.twoFactor

  if (shown === undefined) {
    return expect.unreachable('the card shows the second factor that is on')
  }

  return { bob, factor, shown }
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
    const { bob, factor, shown } = await bobWithEverything(mounted)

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
    expect(mounted.closes).toEqual([[bob.identity, undefined, CLOSE.revoked]])

    for (const device of ['desk', 'phone']) {
      expect(bob.sockets.get(device)?.ended).toEqual([CLOSE.revoked])
    }

    expect((await mounted.card(bob.identity))?.twoFactor).toBeUndefined()

    const notice = await mounted.outbox.next(BOB, 1)

    expect(notice.subject).toBe(NOTICE)
    expect(notice.text).toContain(FORGOT_PASSWORD)
    expect(notice.text).not.toContain('token=')
    expect(mounted.consoleFailures).toEqual([])
  })

  it('leaves the next sign-in by password asking no code', async () => {
    const mounted = await consoleOnMount()
    const { bob, shown } = await bobWithEverything(mounted)

    expect((await mounted.act(bob.identity, 'two-factor', { factor: shown })).status).toBe(204)

    const signedIn = await mounted.auth.handler(passwordStepRequest(BOB, PASSWORD, 'laptop'))

    expect(await signedIn.json()).not.toHaveProperty('twoFactorRedirect')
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
    expect(mounted.outbox.to(BOB)).toHaveLength(1)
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
    expect(mounted.outbox.to(BOB)).toHaveLength(1)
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

  it("answers 409 own-account to the operator's own account before its turn, changing nothing", async () => {
    const mounted = await consoleOnMount()
    const { operator } = mounted
    const factor = await secondFactorOn(mounted.auth, operator.device, operator.token)
    const shown = (await mounted.card(operator.identity))?.twoFactor ?? ''
    const own = { ...operator, token: factor.token }

    expect(
      await mounted.act(operator.identity, 'two-factor', { factor: shown }, own),
    ).toMatchObject({ status: 409, body: { code: 'own-account' } })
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
    expect(mounted.outbox.to(BOB)).toHaveLength(1)
    expect(mounted.consoleFailures).toEqual([error])
  })
})
