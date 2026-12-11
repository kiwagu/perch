import { describe, expect, it, vi } from 'vitest'

import { identityIdFactory } from '@workspace/ids'
import { CONTRACT_VALUES } from '@workspace/kernel'

import { holdTurn, signedInOn, turnsAsked } from '../../auth/auth-handler/__fixtures__/mount'
import {
  type ConsolePortsMount,
  consolePortsOnMount,
  outcomeOf,
} from '../__fixtures__/console-ports'
import { profiledOn } from '../__fixtures__/profiles'

import { renameAccount } from './rename.policy'

/** The account the operator acts on. */
const BOB = 'bob@example.test'

/** The most characters a name has, as the contract says it. */
const { maxLength: MAX_NAME } = CONTRACT_VALUES['profile.name']

/** Bob signed in on his desk, with his profile, named Bob, on a device subscribed to his region. */
async function bobWithProfile(mounted: ConsolePortsMount) {
  const bob = await signedInOn(mounted, BOB, ['desk'])
  const device = await profiledOn(mounted.hub, bob.identity, 'Bob', BOB)

  return { bob, device }
}

/** The operator's rename of `id`'s account to `name`, as a spec compares its answer. */
const renaming = (mounted: ConsolePortsMount) => {
  const rename = renameAccount(mounted.ports)

  return async (id: string, name: string) => outcomeOf(await rename(mounted.asker, { id, name }))
}

describe('renameAccount', () => {
  it("names the account's profile as given, trimmed, through its private region, which its devices see", async () => {
    const mounted = await consolePortsOnMount()
    const { bob, device } = await bobWithProfile(mounted)

    expect(await renaming(mounted)(bob.identity, '  Robert  ')).toEqual({ ok: undefined })
    expect(await device.nameSeen()).toBe('Robert')
    expect((await mounted.card(bob.identity))?.name).toBe('Robert')
  })

  it('takes a name of the limit once trimmed', async () => {
    const mounted = await consolePortsOnMount()
    const { bob } = await bobWithProfile(mounted)
    const name = 'r'.repeat(MAX_NAME)

    expect(await renaming(mounted)(bob.identity, ` ${name} `)).toEqual({ ok: undefined })
    expect((await mounted.card(bob.identity))?.name).toBe(name)
  })

  it.each([
    { name: '', code: 'name-required' },
    { name: '   ', code: 'name-required' },
    { name: 'r'.repeat(MAX_NAME + 1), code: 'name-too-long' },
  ])('refuses the name "$name" $code, writing nothing', async ({ name, code }) => {
    const mounted = await consolePortsOnMount()
    const { bob, device } = await bobWithProfile(mounted)
    const heard = device.received.length

    expect(await renaming(mounted)(bob.identity, name)).toEqual({ refused: code })
    expect(device.received).toHaveLength(heard)
    expect((await mounted.card(bob.identity))?.name).toBe('Bob')
  })

  it('answers failed to an account that has no profile yet, writing nothing', async () => {
    const mounted = await consolePortsOnMount()
    const bob = await signedInOn(mounted, BOB, ['desk'])

    expect(await renaming(mounted)(bob.identity, 'Robert')).toEqual({ refused: 'failed' })
    expect(await mounted.card(bob.identity)).toMatchObject({ hasProfile: false, name: 'Ann' })
  })

  it("renames in the account's turn, after the work asked of the account before it", async () => {
    const mounted = await consolePortsOnMount()
    const { bob, device } = await bobWithProfile(mounted)
    const release = await holdTurn(mounted.turns, bob.identity)
    const asked = turnsAsked(mounted.turns)
    const renamed = renaming(mounted)(bob.identity, 'Robert')

    await vi.waitFor(() => expect(asked(bob.identity)).toBe(1))
    expect((await mounted.card(bob.identity))?.name).toBe('Bob')

    release()

    expect(await renamed).toEqual({ ok: undefined })
    expect(await device.nameSeen()).toBe('Robert')
  })

  it('answers account-gone for an id no account has, and for an id of another form', async () => {
    const mounted = await consolePortsOnMount()

    for (const id of [identityIdFactory.create(), 'nonsense']) {
      expect(await renaming(mounted)(id, 'Robert')).toEqual({ refused: 'account-gone' })
    }
  })

  it('answers account-gone for an account removed while it waited for its turn', async () => {
    const mounted = await consolePortsOnMount()
    const { bob } = await bobWithProfile(mounted)
    const release = await holdTurn(mounted.turns, bob.identity)
    const asked = turnsAsked(mounted.turns)
    const renamed = renaming(mounted)(bob.identity, 'Robert')

    await vi.waitFor(() => expect(asked(bob.identity)).toBe(1))
    ;(await mounted.teardown.remove(bob.identity))._unsafeUnwrap()
    release()

    expect(await renamed).toEqual({ refused: 'account-gone' })
  })
})
