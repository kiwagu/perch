import { okAsync } from 'neverthrow'
import { describe, expect, it, vi } from 'vitest'

import { holdTurn, signedInOn, turnsAsked } from '../../auth/auth-handler/__fixtures__/mount'
import { consolePortsOnMount, outcomeOf } from '../__fixtures__/console-ports'

import { inAccountTurn } from './account-turn.policy'

describe('inAccountTurn', () => {
  it('does the work on the account as its turn reads it', async () => {
    const mounted = await consolePortsOnMount()
    const bob = await signedInOn(mounted, 'bob@example.test', ['desk'])

    expect(
      outcomeOf(
        await inAccountTurn(mounted.ports, bob.identity, (account) => okAsync(account.email)),
      ),
    ).toEqual({ ok: 'bob@example.test' })
  })

  it('reads the account in its turn and answers account-gone for one removed meanwhile', async () => {
    const mounted = await consolePortsOnMount()
    const bob = await signedInOn(mounted, 'bob@example.test', ['desk'])
    const release = await holdTurn(mounted.turns, bob.identity)
    const asked = turnsAsked(mounted.turns)
    const work = vi.fn(() => okAsync('done'))
    const turn = inAccountTurn(mounted.ports, bob.identity, work)

    await vi.waitFor(() => expect(asked(bob.identity)).toBe(1))
    ;(await mounted.teardown.remove(bob.identity))._unsafeUnwrap()
    release()

    expect(outcomeOf(await turn)).toEqual({ refused: 'account-gone' })
    expect(work).not.toHaveBeenCalled()
  })
})
