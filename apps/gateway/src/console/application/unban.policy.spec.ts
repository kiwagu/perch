import { errAsync } from 'neverthrow'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { dataError } from '@workspace/data'
import { identityIdFactory } from '@workspace/ids'
import { CLOSE } from '@workspace/replica/protocol'

import { AccountTeardown } from '../../auth/account-teardown'
import { holdTurn, turnsAsked } from '../../auth/auth-handler/__fixtures__/mount'
import { banOf } from '../__fixtures__/ban-rows'
import { closeConsoleAuth } from '../__fixtures__/operators'
import { endingsOf, standing } from '../__fixtures__/standing'

afterEach(closeConsoleAuth)

describe('unbanAccount', () => {
  it('lifts the ban and its reason, the sessions it ended staying ended, and closes nothing', async () => {
    const { auth, bob, act, closes } = await standing()

    expect(await act('ban', { reason: 'spam' })).toEqual({ ok: undefined })
    expect(await act('unban')).toEqual({ ok: undefined })
    expect(await banOf(auth.local, bob.identity)).toEqual({ banned: false })
    expect(await endingsOf(auth, bob)).toEqual([[bob.device, 'banned']])
    expect(closes.map(({ code }) => code)).toEqual([CLOSE.banned])
  })

  it('leaves an account that is not banned as it is, its session live', async () => {
    const { auth, bob, act, closes } = await standing()

    expect(await act('unban')).toEqual({ ok: undefined })
    expect(await banOf(auth.local, bob.identity)).toEqual({ banned: false })
    expect((await auth.sessions.read(bob.token)).kind).toBe('session')
    expect(closes).toEqual([])
  })

  it('answers the failure of a lift that failed', async () => {
    const error = dataError('data:WRITE_FAILED', 'the directory is gone')
    const { act } = await standing({
      bans: (real) => ({
        ban: (identity, reason) => real.ban(identity, reason),
        unban: () => errAsync(error),
      }),
    })

    expect(await act('unban')).toEqual({ failed: 'data:WRITE_FAILED' })
  })

  it('answers account-gone for an id no account has, and for an id of another form', async () => {
    const { actOn, closes } = await standing()

    for (const id of [identityIdFactory.create(), 'nonsense']) {
      expect(await actOn(id, 'unban')).toEqual({ refused: 'account-gone' })
    }

    expect(closes).toEqual([])
  })

  it('answers account-gone for an account removed while it waited for its turn, closing nothing', async () => {
    const { auth, turns, bob, act, closes } = await standing()
    const release = await holdTurn(turns, bob.identity)
    const asked = turnsAsked(turns)
    const acting = act('unban')

    await vi.waitFor(() => expect(asked(bob.identity)).toBe(1))
    ;(await new AccountTeardown(auth.local).remove(bob.identity))._unsafeUnwrap()
    release()

    expect(await acting).toEqual({ refused: 'account-gone' })
    expect(closes).toEqual([])
  })
})
