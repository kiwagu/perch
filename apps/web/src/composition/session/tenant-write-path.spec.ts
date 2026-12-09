import { afterEach, describe, expect, it, vi } from 'vitest'

import { identityIdFactory, tenantIdFactory } from '@workspace/ids'
import { CONTRACT_ROLES } from '@workspace/kernel'
import type { Membership } from '@workspace/replica/protocol'

import {
  createSettings,
  type SettingsRow,
  settingsIdOf,
  settingsShape,
} from '../__fixtures__/organisation-settings'
import { openTestWorld, type TestWorld } from '../__fixtures__/session'
import { signedIn } from '../__fixtures__/signed-in'
import { type KeptDevice, memoryStorage } from '../storage'

/**
 * Writes into one organisation's tenant region, named by its key: whichever organisation is
 * current, under the identity's write lock as every write, and refused once that organisation's
 * database is not open or the caller's own condition no longer holds when the write is admitted.
 */

const acme: Membership = {
  tenant: { id: tenantIdFactory.create(), key: 'acme', name: 'Acme' },
  role: CONTRACT_ROLES.admin,
  generation: { at: '2026-12-09T10:00:00Z', id: 'mbr_acme' },
}

const globex: Membership = {
  tenant: { id: tenantIdFactory.create(), key: 'globex', name: 'Globex' },
  role: CONTRACT_ROLES.admin,
  generation: { at: '2026-12-09T10:00:00Z', id: 'mbr_globex' },
}

const ann: KeptDevice = {
  identity: { id: identityIdFactory.create(), email: 'ann@example.test' },
  token: 'token-ann',
  memberships: [acme, globex],
  revision: 0,
}

const worlds: TestWorld[] = []

afterEach(async () => {
  await Promise.all(worlds.splice(0).map((world) => world.close()))
})

/** Ann's session on a page load, offline, once its tab leads; `acme` is current, the first by key. */
async function annsSession() {
  const storage = memoryStorage()

  signedIn(storage, ann)

  const world = await openTestWorld({ storage, online: false })

  worlds.push(world)
  expect((await world.session.restore()).isOk()).toBe(true)
  await vi.waitFor(() => expect(world.states.at(-1)).toEqual({ leader: true, channel: 'down' }))

  return world
}

/** The settings row of the organisation `key` with a language: a write in its tenant region. */
const settingsOf = (key: string, locale: 'en' | 'es') => ({ id: settingsIdOf(key), locale })

/** The settings rows the organisation `key`'s database holds on this device, by id. */
async function settingsIn(world: TestWorld, key: string): Promise<readonly SettingsRow[]> {
  const view = world.session.space()?.tenant(key) ?? expect.unreachable(`${key} open`)

  return (await view.runner.read(settingsShape, {}))._unsafeUnwrap()
}

describe('tenantWritePath', () => {
  it('writes into the organisation it names while another is current', async () => {
    const world = await annsSession()

    expect(world.session.currentTenant()?.tenant.key).toBe('acme')
    expect(
      (
        await world.session
          .tenantWritePath('globex')
          .run(createSettings, settingsOf('globex', 'es'))
      ).isOk(),
    ).toBe(true)
    expect(await world.session.space()?.flush()).toBeDefined()

    expect(await settingsIn(world, 'globex')).toEqual([settingsOf('globex', 'es')])
    expect(await settingsIn(world, 'acme')).toEqual([])
  })

  it('refuses an organisation whose database is not open, writing nothing', async () => {
    const world = await annsSession()

    const written = await world.session
      .tenantWritePath('initech')
      .run(createSettings, settingsOf('initech', 'en'))

    expect(written._unsafeUnwrapErr().code).toBe('data:WRITE_REJECTED')
    expect(await settingsIn(world, 'acme')).toEqual([])
  })

  it("refuses when the caller's condition no longer holds once the write is admitted", async () => {
    const world = await annsSession()

    const written = await world.session
      .tenantWritePath('globex', () => false)
      .run(createSettings, settingsOf('globex', 'en'))

    expect(written._unsafeUnwrapErr().code).toBe('data:WRITE_REJECTED')
    expect(await settingsIn(world, 'globex')).toEqual([])
  })
})
