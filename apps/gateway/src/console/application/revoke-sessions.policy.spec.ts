import { errAsync } from 'neverthrow'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { dataError } from '@workspace/data'
import { identityIdFactory } from '@workspace/ids'
import { CLOSE } from '@workspace/replica/protocol'

import { afterEnding, HELLO_TIMINGS, signInWindow } from '../../auth/__fixtures__/sign-in-window'
import { expiredThenRevoked } from '../../auth/__fixtures__/stale-session'
import { AccountTeardown } from '../../auth/account-teardown'
import { tokenOf } from '../../auth/auth-handler/__fixtures__/code-step'
import {
  holdTurn,
  liveSession,
  PASSWORD,
  type SignedInAccount,
  signedInOn,
  signInRequest,
  turnsAsked,
  welcomed,
} from '../../auth/auth-handler/__fixtures__/mount'
import { banOf } from '../__fixtures__/ban-rows'
import {
  type ConsolePortsMount,
  consolePortsOnMount,
  outcomeOf,
} from '../__fixtures__/console-ports'
import { closeConsoleAuth } from '../__fixtures__/operators'
import { endingsOf, standing } from '../__fixtures__/standing'

import { revokeAccountSessions } from './revoke-sessions.policy'

afterEach(closeConsoleAuth)

describe('revokeAccountSessions', () => {
  it('signs every device of the account out, revoked, and closes the sockets of the sessions it ended 4001 once that committed', async () => {
    const { auth, bob, act, closes } = await standing()
    const session = await liveSession(auth.sessions, bob.token)

    expect(await act('sign-out')).toEqual({ ok: undefined })
    expect(await endingsOf(auth, bob)).toEqual([[bob.device, 'revoked']])
    expect(closes).toEqual([
      {
        identity: bob.identity,
        sessions: [session],
        code: CLOSE.revoked,
        account: { banned: false },
        live: [],
      },
    ])
    expect((await auth.sessions.read(bob.token)).kind).toBe('none')
  })

  it('answers the failure of an ending that failed, and closes nothing', async () => {
    const error = dataError('data:WRITE_FAILED', 'the directory is gone')
    const { act, closes } = await standing({
      sessions: (auth) => ({
        revokeAll: () => errAsync(error),
        identityOf: (email) => auth.sessions.identityOf(email),
      }),
    })

    expect(await act('sign-out')).toEqual({ failed: 'data:WRITE_FAILED' })
    expect(closes).toEqual([])
  })

  it("refuses the operator's own account own-account before taking its turn, changing nothing", async () => {
    const { auth, turns, ann, act, steps, closes } = await standing()
    const asked = turnsAsked(turns)

    expect(await act('sign-out', {}, ann)).toEqual({ refused: 'own-account' })
    expect(asked(ann.identity)).toBe(0)
    expect(await banOf(auth.local, ann.identity)).toEqual({ banned: false })
    expect((await auth.sessions.read(ann.token)).kind).toBe('session')
    expect(steps).toEqual([])
    expect(closes).toEqual([])
  })

  it('answers account-gone for an id no account has, and for an id of another form', async () => {
    const { actOn, closes } = await standing()

    for (const id of [identityIdFactory.create(), 'nonsense']) {
      expect(await actOn(id, 'sign-out')).toEqual({ refused: 'account-gone' })
    }

    expect(closes).toEqual([])
  })

  it('answers account-gone for an account removed while it waited for its turn, closing nothing', async () => {
    const { auth, turns, bob, act, closes } = await standing()
    const release = await holdTurn(turns, bob.identity)
    const asked = turnsAsked(turns)
    const acting = act('sign-out')

    await vi.waitFor(() => expect(asked(bob.identity)).toBe(1))
    ;(await new AccountTeardown(auth.local).remove(bob.identity))._unsafeUnwrap()
    release()

    expect(await acting).toEqual({ refused: 'account-gone' })
    expect(closes).toEqual([])
  })
})

/** The account the operator signs out beside its own sign-ins. */
const BOB = 'bob@example.test'

/** A client address the account's own sign-ins come from. */
const ELSEWHERE = '203.0.113.20'

/** Bob signs in on `device` through the mount, as the web signs in: his new session's token. */
async function signedInThroughMount(mounted: ConsolePortsMount, device: string): Promise<string> {
  const answer = await mounted.route(signInRequest(BOB, PASSWORD, device), ELSEWHERE)

  expect(answer?.status).toBe(200)

  return tokenOf(await answer?.json())
}

/** The socket `account` holds on `device`; the test fails when it holds none. */
function socketOf(account: SignedInAccount, device: string) {
  return account.sockets.get(device) ?? expect.unreachable('a socket welcomed')
}

/** The operator's sign-out of `identity`'s every device, as a spec compares its answer. */
const signingOut = async (mounted: ConsolePortsMount, identity: string) =>
  outcomeOf(await revokeAccountSessions(mounted.ports)(mounted.asker, { id: identity }))

describe("revokeAccountSessions, beside the account's own sign-ins", () => {
  it.each(HELLO_TIMINGS)(
    'keeps the socket of a device signed in between the sign-out and its close, its hello %s',
    async (timing) => {
      const mounted = await consolePortsOnMount()
      const bob = await signedInOn(mounted, BOB, ['desk', 'phone'])
      const window = signInWindow({
        registry: mounted.registry,
        sessions: mounted.sessions,
        identity: bob.identity,
        device: 'tablet',
        timing,
        signIn: () => signedInThroughMount(mounted, 'tablet'),
      })
      const ending = mounted.sessions.revokeAll.bind(mounted.sessions)

      vi.spyOn(mounted.sessions, 'revokeAll').mockImplementationOnce(
        afterEnding(ending, window.during),
      )

      expect(await signingOut(mounted, bob.identity)).toEqual({ ok: undefined })
      expect(['desk', 'phone'].map((device) => socketOf(bob, device).ended)).toEqual([
        [CLOSE.revoked],
        [CLOSE.revoked],
      ])

      const kept = window.socket()

      expect(kept?.ended).toEqual([])
      expect(mounted.registry.forIdentity(bob.identity)).toEqual([kept])
      expect((await mounted.sessions.read(window.token())).kind).toBe('session')
    },
  )

  it('closes 4001 a socket whose session ended before the sign-out, a device signed in between it and its close keeping its own', async () => {
    const mounted = await consolePortsOnMount()
    const bob = await signedInOn(mounted, BOB, ['desk', 'phone'])

    await expiredThenRevoked(
      mounted.local,
      mounted.sessions,
      mounted.clock,
      bob.identity,
      bob.tokens.get('phone') ?? '',
    )
    expect(socketOf(bob, 'phone').ended).toEqual([])

    const window = signInWindow({
      registry: mounted.registry,
      sessions: mounted.sessions,
      identity: bob.identity,
      device: 'tablet',
      timing: 'registered before the close',
      signIn: () => signedInThroughMount(mounted, 'tablet'),
    })
    const ending = mounted.sessions.revokeAll.bind(mounted.sessions)

    vi.spyOn(mounted.sessions, 'revokeAll').mockImplementationOnce(
      afterEnding(ending, window.during),
    )

    expect(await signingOut(mounted, bob.identity)).toEqual({ ok: undefined })
    expect(['desk', 'phone'].map((device) => socketOf(bob, device).ended)).toEqual([
      [CLOSE.revoked],
      [CLOSE.revoked],
    ])

    const kept = window.socket()

    expect(kept?.ended).toEqual([])
    expect(mounted.registry.forIdentity(bob.identity)).toEqual([kept])
  })

  it('closes 4001 the sockets of the sessions it ended, a hello that read one before the close refused', async () => {
    const mounted = await consolePortsOnMount()
    const bob = await signedInOn(mounted, BOB, ['desk', 'phone'])
    // The phone's hello is under way again: it read the epoch and its session, live, before the
    // sign-out.
    const phoneHello = mounted.registry.epoch()
    const phoneSession = await liveSession(mounted.sessions, bob.tokens.get('phone') ?? '')

    expect(await signingOut(mounted, bob.identity)).toEqual({ ok: undefined })
    expect(socketOf(bob, 'desk').ended).toEqual([CLOSE.revoked])
    expect(welcomed(mounted.registry, bob.identity, 'phone', phoneSession, phoneHello)).toBe(
      undefined,
    )
    expect(mounted.registry.forIdentity(bob.identity)).toEqual([])
  })
})
