import { errAsync } from 'neverthrow'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { dataError } from '@workspace/data'
import { identityIdFactory } from '@workspace/ids'
import { CONTRACT_VALUES } from '@workspace/kernel'
import { CLOSE } from '@workspace/replica/protocol'

import { AccountTeardown } from '../../auth/account-teardown'
import { holdTurn, turnsAsked } from '../../auth/auth-handler/__fixtures__/mount'
import { banOf } from '../__fixtures__/ban-rows'
import { closeConsoleAuth } from '../__fixtures__/operators'
import { endingsOf, standing } from '../__fixtures__/standing'

afterEach(closeConsoleAuth)

/** The most characters a ban's reason has, as the contract says it. */
const { maxLength: MAX_REASON } = CONTRACT_VALUES['ban-reason']

describe('banAccount', () => {
  it('bans the account with the reason given, ends its sessions banned, and closes its sockets 4004 once that committed', async () => {
    const { auth, bob, act, closes } = await standing()

    expect(await act('ban', { reason: '  spam  ' })).toEqual({ ok: undefined })
    expect(await banOf(auth.local, bob.identity)).toEqual({ banned: true, ban_reason: 'spam' })
    expect(await endingsOf(auth, bob)).toEqual([[bob.device, 'banned']])
    expect(closes).toEqual([
      {
        identity: bob.identity,
        code: CLOSE.banned,
        account: { banned: true, ban_reason: 'spam' },
        live: [],
      },
    ])
    expect((await auth.sessions.read(bob.token)).kind).toBe('none')
  })

  it('bans with no reason when the input names none', async () => {
    const { auth, bob, act } = await standing()

    expect(await act('ban', {})).toEqual({ ok: undefined })
    expect(await banOf(auth.local, bob.identity)).toEqual({ banned: true })
  })

  it('takes a reason of the limit', async () => {
    const { auth, bob, act } = await standing()
    const reason = 'x'.repeat(MAX_REASON)

    expect(await act('ban', { reason })).toEqual({ ok: undefined })
    expect(await banOf(auth.local, bob.identity)).toEqual({ banned: true, ban_reason: reason })
  })

  it('answers the failure of a ban that failed, and closes nothing', async () => {
    const error = dataError('data:WRITE_FAILED', 'the directory is gone')
    const { act, closes } = await standing({
      bans: (real) => ({ ban: () => errAsync(error), unban: (identity) => real.unban(identity) }),
    })

    expect(await act('ban', { reason: 'spam' })).toEqual({ failed: 'data:WRITE_FAILED' })
    expect(closes).toEqual([])
  })

  it("refuses the operator's own account own-account before taking its turn, changing nothing", async () => {
    const { auth, turns, ann, act, steps, closes } = await standing()
    const asked = turnsAsked(turns)

    expect(await act('ban', { reason: 'spam' }, ann)).toEqual({ refused: 'own-account' })
    expect(asked(ann.identity)).toBe(0)
    expect(await banOf(auth.local, ann.identity)).toEqual({ banned: false })
    expect((await auth.sessions.read(ann.token)).kind).toBe('session')
    expect(steps).toEqual([])
    expect(closes).toEqual([])
  })

  it('answers account-gone for an id no account has, and for an id of another form', async () => {
    const { actOn, closes } = await standing()

    for (const id of [identityIdFactory.create(), 'nonsense']) {
      expect(await actOn(id, 'ban', { reason: 'spam' })).toEqual({ refused: 'account-gone' })
    }

    expect(closes).toEqual([])
  })

  it('answers account-gone for an account removed while it waited for its turn, closing nothing', async () => {
    const { auth, turns, bob, act, closes } = await standing()
    const release = await holdTurn(turns, bob.identity)
    const asked = turnsAsked(turns)
    const acting = act('ban', { reason: 'spam' })

    await vi.waitFor(() => expect(asked(bob.identity)).toBe(1))
    ;(await new AccountTeardown(auth.local).remove(bob.identity))._unsafeUnwrap()
    release()

    expect(await acting).toEqual({ refused: 'account-gone' })
    expect(closes).toEqual([])
  })

  it("runs two operators' actions on one account one after the other, in the account's turn", async () => {
    const { auth, turns, bob, cat, act, steps } = await standing()
    const release = await holdTurn(turns, bob.identity)
    const asked = turnsAsked(turns)
    const banning = act('ban', { reason: 'spam' })

    // Ann's ban asks for the account's turn first, then cat's lift of it.
    await vi.waitFor(() => expect(asked(bob.identity)).toBe(1))

    const unbanning = act('unban', {}, bob, cat)

    await vi.waitFor(() => expect(asked(bob.identity)).toBe(2))

    // Neither runs while the account's turn is held.
    expect(steps).toEqual([])
    expect(await banOf(auth.local, bob.identity)).toEqual({ banned: false })

    release()

    expect(await banning).toEqual({ ok: undefined })
    expect(await unbanning).toEqual({ ok: undefined })
    expect(steps).toEqual([
      'ban',
      'ban banned',
      `closed ${CLOSE.banned}`,
      'unban',
      'unban unbanned',
    ])
    expect(await banOf(auth.local, bob.identity)).toEqual({ banned: false })
  })
})
