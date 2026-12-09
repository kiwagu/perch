import { afterEach, describe, expect, it, vi } from 'vitest'

import { ShapeRunner, tenantRegionId } from '@workspace/data'
import {
  identityIdFactory,
  profileIdFactory,
  settingsIdFactory,
  tenantIdFactory,
} from '@workspace/ids'
import { CONTRACT_ROLES } from '@workspace/kernel'
import { privateRegionId, RegionDoc } from '@workspace/replica'
import type { Membership } from '@workspace/replica/protocol'

import {
  organisationSettingsCommands,
  organisationSettingsShape,
} from '../features/organisation/application/organisation-settings/organisation-settings.model.gen'
import { organisationSettingsIdOf } from '../features/organisation/application/organisation-settings/organisation-settings-id'
import {
  settingsCommands,
  settingsShape,
} from '../features/user/application/settings/settings.model.gen'
import {
  profileCommands,
  profileShape,
} from '../features/user/presentation/pages/profile/profile.model.gen'

import { createSettings, setLocale, settingsIdOf } from './__fixtures__/organisation-settings'
import { openTestWorld, type TestGateway, type TestWorld } from './__fixtures__/session'
import { signedIn } from './__fixtures__/signed-in'
import { type KeptDevice, memoryStorage } from './storage'

/**
 * The records each device of an account or of an organisation's admins creates under the one id
 * they all derive: the account's settings and profile, the organisation's settings. Two devices
 * that create one before either create reached the gateway end with one record, at the gateway
 * and on both, and what either of them set on it after its create stays.
 */

const acme: Membership = {
  tenant: { id: tenantIdFactory.create(), key: 'acme', name: 'Acme' },
  role: CONTRACT_ROLES.admin,
  generation: { at: '2026-12-09T10:00:00Z', id: 'mbr_acme' },
}

const ann: KeptDevice = {
  identity: { id: identityIdFactory.create(), email: 'ann@example.test' },
  token: 'token-ann',
  memberships: [acme],
  revision: 0,
}

const worlds: TestWorld[] = []

afterEach(async () => {
  await Promise.all(worlds.splice(0).map((world) => world.close()))
})

/**
 * A browser of Ann's, signed in and leading its tabs, caught up with the gateway on her own region
 * and Acme's, whose gateway then goes out of reach until the spec brings it up: what it writes
 * meanwhile waits to be sent. On `gateway` when given, a gateway of its own otherwise.
 */
async function browser(gateway?: TestGateway): Promise<TestWorld> {
  const storage = memoryStorage()

  signedIn(storage, ann)

  const world = await openTestWorld({
    storage,
    memberships: [acme],
    ...(gateway ? { gateway } : {}),
  })

  worlds.push(world)
  expect((await world.session.restore()).isOk()).toBe(true)

  const engine = await vi.waitFor(
    () => world.session.space()?.sync ?? expect.unreachable('the tab leads'),
  )

  await engine.caughtUp(privateRegionId(ann.identity.id), 30_000)
  await engine.caughtUp(tenantRegionId('acme'), 30_000)

  for (const transport of world.transports()) {
    transport.goOffline()
  }

  return world
}

/** Brings each browser's gateway up and waits until each has sent and taken in everything. */
async function synced(browsers: readonly TestWorld[]): Promise<void> {
  for (const world of browsers) {
    for (const transport of world.transports()) {
      transport.goOnline()
    }
  }

  // A browser settles once its own batches are acknowledged; a second round takes the others' in.
  for (let round = 0; round < 2; round += 1) {
    for (const world of browsers) {
      await (world.session.space()?.sync ?? expect.unreachable('it leads')).settled(30_000)
    }
  }
}

function ok(written: { isOk(): boolean }): void {
  expect(written.isOk()).toBe(true)
}

/**
 * The Lamport time of the last operation a browser's copy of Acme's region holds: an operation it
 * writes next comes later, in every record's order, than every operation with a smaller time.
 */
function lastLamportOf(world: TestWorld): number {
  const region = world.session.space()?.tenant('acme')?.document

  if (!(region instanceof RegionDoc)) {
    return expect.unreachable("acme's region is open")
  }

  return Math.max(
    ...region.doc.frontiers().map((id) => {
      const change = region.doc.getChangeAt(id)

      return change.lamport + id.counter - change.counter
    }),
  )
}

describe('a record two devices ensure before either create reached the gateway', () => {
  it("keeps an organisation's language when two of its admin's browsers created its settings row", async () => {
    const id = organisationSettingsIdOf('acme')
    const first = await browser()
    const second = await browser(first.gateway)
    const writesOf = (world: TestWorld) => world.session.tenantWritePath('acme')

    // The first browser creates the row and gives it a language.
    ok(await writesOf(first).run(organisationSettingsCommands.createOrganisationSettings, { id }))
    ok(await writesOf(first).run(organisationSettingsCommands.updateLocale, { id, locale: 'es' }))
    // The second wrote in the organisation before (another row of the same region), so its create
    // comes later in the record's order than everything the first wrote.
    const other = settingsIdOf('agenda')

    ok(await writesOf(second).run(createSettings, { id: other, locale: 'en' }))
    ok(await writesOf(second).run(setLocale, { id: other, locale: 'es' }))
    expect(lastLamportOf(second)).toBeGreaterThanOrEqual(lastLamportOf(first))
    ok(await writesOf(second).run(organisationSettingsCommands.createOrganisationSettings, { id }))

    await synced([first, second])
    expect(first.gateway.stub.rejections()).toBe(0)

    for (const world of [first, second]) {
      const view = world.session.space()?.tenant('acme') ?? expect.unreachable('acme open')

      expect((await view.runner.read(organisationSettingsShape, { id }))._unsafeUnwrap()).toEqual([
        { id, locale: 'es' },
      ])
      expect(world.published).toEqual([])
    }

    expect(
      (
        await new ShapeRunner(first.gateway.server).read(organisationSettingsShape, { id })
      )._unsafeUnwrap(),
    ).toEqual([{ id, locale: 'es' }])
  })

  it("keeps what each device set on the account's settings and profile when both devices created them", async () => {
    const identity = ann.identity.id
    const settings = settingsIdFactory.create()
    const profile = profileIdFactory.create()
    const first = await browser()
    const second = await browser(first.gateway)

    for (const world of [first, second]) {
      ok(
        await world.commands.execute(settingsCommands.createSettings, {
          id: settings,
          identity,
          locale: 'es',
          theme: 'system',
        }),
      )
      ok(
        await world.commands.execute(profileCommands.createProfile, {
          id: profile,
          identity,
          name: 'Ann',
          email: 'ann@example.test',
        }),
      )
    }

    // After its creates, each device changes what the other leaves alone.
    ok(await first.commands.execute(settingsCommands.updateLocale, { id: settings, locale: 'en' }))
    ok(await first.commands.execute(profileCommands.updateBio, { id: profile, bio: 'Hello' }))
    ok(await second.commands.execute(settingsCommands.updateTheme, { id: settings, theme: 'dark' }))
    ok(await second.commands.execute(profileCommands.updateName, { id: profile, name: 'Ann B' }))

    await synced([first, second])
    expect(first.gateway.stub.rejections()).toBe(0)

    for (const runner of [
      first.session.runner,
      second.session.runner,
      new ShapeRunner(first.gateway.server),
    ]) {
      expect((await runner.read(settingsShape, { identity }))._unsafeUnwrap()).toEqual([
        { id: settings, locale: 'en', theme: 'dark' },
      ])
      expect((await runner.read(profileShape, { identity }))._unsafeUnwrap()).toMatchObject([
        { id: profile, name: 'Ann B', email: 'ann@example.test', bio: 'Hello' },
      ])
    }

    expect([...first.published, ...second.published]).toEqual([])
  })
})
