import { okAsync } from 'neverthrow'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ShapeRunner, tenantRegionId } from '@workspace/data'
import { identityIdFactory, tenantIdFactory } from '@workspace/ids'
import { CONTRACT_ROLES } from '@workspace/kernel'
import { RegionDoc, replaceRegionDoc } from '@workspace/replica'
import type { Membership } from '@workspace/replica/protocol'
import { type SyncEngine, syncHints } from '@workspace/replica/sync'
import { FakeHintChannel, FakeLocks } from '@workspace/replica/testing'

import {
  organisationSettingsCommands,
  organisationSettingsShape,
} from '../features/organisation/application/organisation-settings/organisation-settings.model.gen'
import { organisationSettingsIdOf } from '../features/organisation/application/organisation-settings/organisation-settings-id'

import { browserDatabases, openTestWorld, type TestWorld } from './__fixtures__/session'
import { signedIn } from './__fixtures__/signed-in'
import { createCommandBus } from './commands'
import {
  ORGANISATION_START_LOCK,
  type OrganisationStartsDeps,
  organisationStarts,
  START_RETRY_MS,
} from './organisation-starts'
import { type KeptDevice, memoryStorage } from './storage'

/**
 * The organisations' settings rows a browser ensures: in the tab that leads, for each organisation
 * where the account is admin, once its region caught up, under one lock across the tabs, written
 * into that organisation whichever is current, and never over a row the region holds already.
 */

const membership = (key: string, role: Membership['role']): Membership => ({
  tenant: { id: tenantIdFactory.create(), key, name: key },
  role,
  generation: { at: '2026-12-09T10:00:00Z', id: `mbr_${key}` },
})

const acme = membership('acme', CONTRACT_ROLES.admin)
const globex = membership('globex', CONTRACT_ROLES.admin)
const initech = membership('initech', CONTRACT_ROLES.member)

const ann: KeptDevice = {
  identity: { id: identityIdFactory.create(), email: 'ann@example.test' },
  token: 'token-ann',
  memberships: [acme, globex, initech],
  revision: 0,
}

const worlds: TestWorld[] = []

afterEach(async () => {
  await Promise.all(worlds.splice(0).map((world) => world.close()))
})

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

/** A leading engine whose `caughtUp` answers as `pulled` says, for every region it is asked about. */
function engineOf(pulled: () => Promise<void>) {
  const asked: string[] = []
  const engine: SyncEngine = {
    start: () => {},
    stop: () => {},
    visibility: () => {},
    localWrite: () => {},
    settled: () => Promise.resolve(),
    caughtUp: (region) => {
      asked.push(region)

      return pulled()
    },
    signOut: () => Promise.resolve('offline'),
    channelStopped: () => false,
  }

  return { engine, asked }
}

/** A tab of Ann's browser, offline, with every organisation's database open. */
async function tab(shared: {
  storage: ReturnType<typeof memoryStorage>
  locks?: FakeLocks
  databases?: ReturnType<typeof browserDatabases>
}) {
  const world = await openTestWorld({
    storage: shared.storage,
    online: false,
    ...(shared.locks ? { locks: shared.locks } : {}),
    ...(shared.databases ? { databases: shared.databases } : {}),
  })

  worlds.push(world)
  expect((await world.session.restore()).isOk()).toBe(true)

  return world
}

/**
 * The deps of the starts of `world`, led by `engine` (none: a follower), its roles as `roles`
 * says; `document` stands in for each organisation's region document when given, `executed`
 * keeps each command run, as `<key> <command id>`, and `flushes` each flush a turn asks of an
 * organisation's region, by its key.
 */
function depsOf(
  world: TestWorld,
  engine: SyncEngine | undefined,
  locks: FakeLocks | undefined,
  roles: () => readonly Membership[] = () => world.session.space()?.memberships() ?? [],
  extra: {
    readonly document?: () => object
    readonly executed?: string[]
    readonly flushes?: string[]
    /** The organisation's region document each command ran on, as the view held it then. */
    readonly executedOn?: object[]
    /** How far that document had pulled the region from the gateway when the command ran. */
    readonly pulledAt?: number[]
    /** Whether each command went through. */
    readonly succeeded?: boolean[]
  } = {},
): OrganisationStartsDeps {
  return {
    session: world.session,
    space: () => {
      const space = world.session.space()

      return (
        space && {
          identity: space.identity,
          sync: engine,
          memberships: roles,
          tenant: (key: string) => {
            const view = space.tenant(key)

            return (
              view && {
                ...view,
                ...(extra.document ? { document: extra.document() } : {}),
                flush: () => {
                  extra.flushes?.push(key)

                  return view.flush()
                },
              }
            )
          },
        }
      )
    },
    clock: world.clock,
    locks,
    logger: { warn: () => {} },
    commandsFor: (key, admitted) => {
      const bus = createCommandBus({
        writePath: world.session.tenantWritePath(key, admitted),
        session: world.session,
        deviceId: 'device-test',
        logger: { info: () => {}, warn: () => {} },
        events: { publish: () => okAsync(undefined) },
      })

      return {
        execute: (command, params) => {
          extra.executed?.push(`${key} ${command.id}`)
          const document = world.session.space()?.tenant(key)?.document

          extra.executedOn?.push(document ?? {})
          extra.pulledAt?.push(document instanceof RegionDoc ? document.pulled() : -1)

          const run = bus.execute(command, params)

          void run.match(
            () => extra.succeeded?.push(true),
            () => extra.succeeded?.push(false),
          )

          return run
        },
      }
    },
  }
}

/** Another tab holds the start's lock of Ann's organisation `key` until the answer is called. */
function heldLock(locks: FakeLocks, key: string): () => void {
  let release = () => {}
  const held = new Promise<void>((resolve) => {
    release = resolve
  })

  void locks.request(`${ORGANISATION_START_LOCK}.${ann.identity.id}.${key}`, {}, () => held)

  return release
}

/** The engine of `world`'s tab, once the tab leads. */
const leadingEngine = (world: TestWorld): Promise<SyncEngine> =>
  vi.waitFor(() => world.session.space()?.sync ?? expect.unreachable('the tab leads'))

/** The region document the organisation `key`'s view of `world` holds now. */
function regionDocOf(world: TestWorld, key: string): RegionDoc {
  const document = world.session.space()?.tenant(key)?.document

  return document instanceof RegionDoc ? document : expect.unreachable(`${key} open`)
}

/** The settings rows the organisation `key`'s database holds on `world`'s device. */
async function rowsOf(world: TestWorld, key: string) {
  const view = world.session.space()?.tenant(key) ?? expect.unreachable(`${key} open`)

  expect((await view.flush()).isOk()).toBe(true)

  return (
    await view.runner.read(organisationSettingsShape, { id: organisationSettingsIdOf(key) })
  )._unsafeUnwrap()
}

describe('organisationStarts', () => {
  it("creates the one row of each admin's organisation once its region caught up, whichever is current", async () => {
    const storage = memoryStorage()

    signedIn(storage, ann)

    const world = await tab({ storage })
    const { engine, asked } = engineOf(() => Promise.resolve())

    organisationStarts(depsOf(world, engine, undefined)).syncState({ leader: true, channel: 'up' })

    await expect.poll(async () => (await rowsOf(world, 'globex')).length).toBe(1)
    expect(await rowsOf(world, 'acme')).toEqual([{ id: organisationSettingsIdOf('acme') }])
    expect(await rowsOf(world, 'initech')).toEqual([])
    expect(asked.sort()).toEqual([tenantRegionId('acme'), tenantRegionId('globex')])
  })

  it('creates nothing while the region has not caught up', async () => {
    const storage = memoryStorage()

    signedIn(storage, ann)

    const world = await tab({ storage })
    const { engine } = engineOf(() => new Promise(() => {}))

    organisationStarts(depsOf(world, engine, undefined)).syncState({ leader: true, channel: 'up' })
    await settle()

    expect(await rowsOf(world, 'acme')).toEqual([])
  })

  it('creates nothing in a tab that follows', async () => {
    const storage = memoryStorage()

    signedIn(storage, ann)

    const world = await tab({ storage })

    organisationStarts(depsOf(world, undefined, undefined)).syncState({
      leader: false,
      channel: 'up',
    })
    await settle()

    expect(await rowsOf(world, 'acme')).toEqual([])
  })

  it('keeps a row the region holds already, with its language, and creates no other', async () => {
    const storage = memoryStorage()

    signedIn(storage, ann)

    const world = await tab({ storage })
    const id = organisationSettingsIdOf('acme')
    const deps = depsOf(world, engineOf(() => Promise.resolve()).engine, undefined)

    expect(
      (
        await deps
          .commandsFor('acme', () => true)
          .execute(organisationSettingsCommands.createOrganisationSettings, { id })
      ).isOk(),
    ).toBe(true)
    expect(
      (
        await deps
          .commandsFor('acme', () => true)
          .execute(organisationSettingsCommands.updateLocale, { id, locale: 'es' })
      ).isOk(),
    ).toBe(true)

    organisationStarts(deps).syncState({ leader: true, channel: 'up' })
    await expect.poll(async () => (await rowsOf(world, 'globex')).length).toBe(1)

    expect(await rowsOf(world, 'acme')).toEqual([{ id, locale: 'es' }])
  })

  it('tries again after a catch-up that failed', async () => {
    const storage = memoryStorage()

    signedIn(storage, ann)

    const world = await tab({ storage })
    let failing = true
    const { engine, asked } = engineOf(() => {
      if (failing) {
        failing = false

        return Promise.reject(new Error('not yet'))
      }

      return Promise.resolve()
    })

    organisationStarts(depsOf(world, engine, undefined)).syncState({ leader: true, channel: 'up' })

    await expect.poll(async () => (await rowsOf(world, 'acme')).length).toBe(1)
    expect(
      asked.filter((region) => region === tenantRegionId('acme')).length,
    ).toBeGreaterThanOrEqual(1)
    expect(START_RETRY_MS).toBeGreaterThan(0)
  })

  it('writes nothing when the role was taken away between the catch-up and the write', async () => {
    const storage = memoryStorage()

    signedIn(storage, ann)

    const world = await tab({ storage })
    let admin = true
    const roles = () => (admin ? [acme] : [{ ...acme, role: CONTRACT_ROLES.member }])
    const { engine } = engineOf(async () => {
      admin = false
    })

    organisationStarts(depsOf(world, engine, undefined, roles)).syncState({
      leader: true,
      channel: 'up',
    })
    await settle()
    await settle()

    expect(await rowsOf(world, 'acme')).toEqual([])
  })

  it("lets one tab create the row at a time: a second leader reads the first one's row and creates none", async () => {
    const storage = memoryStorage()
    const locks = new FakeLocks()
    const databases = browserDatabases({ tenants: true })
    const executed: string[] = []
    const flushes = { a: [] as string[], b: [] as string[] }

    signedIn(storage, { ...ann, memberships: [acme] })

    const a = await tab({ storage, locks, databases })
    const b = await tab({ storage, locks, databases })
    const caught = () => Promise.resolve()

    organisationStarts(
      depsOf(a, engineOf(caught).engine, locks, undefined, { executed, flushes: flushes.a }),
    ).syncState({ leader: true, channel: 'up' })
    organisationStarts(
      depsOf(b, engineOf(caught).engine, locks, undefined, { executed, flushes: flushes.b }),
    ).syncState({ leader: true, channel: 'up' })

    // Each turn flushes before it reads and once it is done: both turns ran to their end.
    await expect.poll(() => [flushes.a.length >= 2, flushes.b.length >= 2]).toEqual([true, true])

    expect(executed).toEqual([`acme ${organisationSettingsCommands.createOrganisationSettings.id}`])
    expect(await rowsOf(b, 'acme')).toEqual([{ id: organisationSettingsIdOf('acme') }])
  })

  it('keeps the language a tab stored when another tab of the browser leads next', async () => {
    const storage = memoryStorage()
    const locks = new FakeLocks()
    const databases = browserDatabases({ tenants: true })
    const executed: string[] = []
    const flushes: string[] = []
    const id = organisationSettingsIdOf('acme')

    signedIn(storage, { ...ann, memberships: [acme] })

    const a = await tab({ storage, locks, databases })
    const b = await tab({ storage, locks, databases })
    const caught = () => Promise.resolve()
    const deps = depsOf(a, engineOf(caught).engine, locks, undefined, { executed })

    organisationStarts(deps).syncState({ leader: true, channel: 'up' })
    await expect.poll(async () => (await rowsOf(a, 'acme')).length).toBe(1)
    expect(
      (
        await deps
          .commandsFor('acme', () => true)
          .execute(organisationSettingsCommands.updateLocale, { id, locale: 'es' })
      ).isOk(),
    ).toBe(true)
    expect((await a.session.space()?.tenant('acme')?.flush())?.isOk()).toBe(true)

    organisationStarts(
      depsOf(b, engineOf(caught).engine, locks, undefined, { executed, flushes }),
    ).syncState({ leader: true, channel: 'up' })

    // B's turn flushes before it reads and once it is done: it ran to its end.
    await expect.poll(() => flushes.length).toBeGreaterThanOrEqual(2)

    expect(executed).toEqual([
      `acme ${organisationSettingsCommands.createOrganisationSettings.id}`,
      `acme ${organisationSettingsCommands.updateLocale.id}`,
    ])
    expect(await rowsOf(b, 'acme')).toEqual([{ id, locale: 'es' }])
  })

  it('takes the start up again once the account is admin again, after a turn its role went in', async () => {
    const storage = memoryStorage()
    const locks = new FakeLocks()

    signedIn(storage, { ...ann, memberships: [acme] })

    const world = await tab({ storage, locks })
    let admin = true
    const roles = () => [{ ...acme, role: admin ? CONTRACT_ROLES.admin : CONTRACT_ROLES.member }]
    const release = heldLock(locks, 'acme')
    const starts = organisationStarts(
      depsOf(world, engineOf(() => Promise.resolve()).engine, locks, roles),
    )

    starts.syncState({ leader: true, channel: 'up' })
    // The start caught up and waits for the lock another tab holds; meanwhile the role goes.
    await expect.poll(() => locks.queue.length).toBe(1)
    admin = false
    release()
    await expect.poll(() => locks.queue.length).toBe(0)
    await settle()
    await settle()

    expect(await rowsOf(world, 'acme')).toEqual([])

    admin = true
    starts.syncState({ leader: true, channel: 'up' })

    await expect.poll(async () => (await rowsOf(world, 'acme')).length).toBe(1)
  })

  it('creates nothing in a turn whose region document was replaced since its catch-up, and catches up again', async () => {
    const storage = memoryStorage()
    const locks = new FakeLocks()

    signedIn(storage, { ...ann, memberships: [acme] })

    const world = await tab({ storage, locks })
    let document: object = {}
    let catchUps = 0
    // The first catch-up answers; the one after the replacement waits, as a fresh document does.
    const { engine } = engineOf(() => {
      catchUps += 1

      return catchUps === 1 ? Promise.resolve() : new Promise(() => {})
    })
    const release = heldLock(locks, 'acme')

    organisationStarts(
      depsOf(world, engine, locks, undefined, { document: () => document }),
    ).syncState({ leader: true, channel: 'up' })
    await expect.poll(() => locks.queue.length).toBe(1)
    // A reset replaces the region's document with an empty one while the start waits.
    document = {}
    release()
    await expect.poll(() => catchUps).toBe(2)
    await settle()

    expect(await rowsOf(world, 'acme')).toEqual([])
  })

  it("creates the row on a document another tab's reset reopened while the engine still says caught up, and keeps the language the gateway holds", async () => {
    const id = organisationSettingsIdOf('acme')
    const admin = { ...ann, memberships: [acme] }
    // Another browser of an admin creates the row, gives it a language and syncs it.
    const theirs = memoryStorage()

    signedIn(theirs, admin)

    const elsewhere = await openTestWorld({ storage: theirs, memberships: [acme] })

    worlds.push(elsewhere)
    expect((await elsewhere.session.restore()).isOk()).toBe(true)
    await leadingEngine(elsewhere)
    // It writes as the lower peer: where its create and the reopened document's carry the same
    // Lamport time, a fresh map of the reopened document's would win the record's key.
    regionDocOf(elsewhere, 'acme').doc.setPeerId(1n)

    const toAcme = elsewhere.session.tenantWritePath('acme')

    expect(
      (await toAcme.run(organisationSettingsCommands.createOrganisationSettings, { id })).isOk(),
    ).toBe(true)
    expect(
      (await toAcme.run(organisationSettingsCommands.updateLocale, { id, locale: 'es' })).isOk(),
    ).toBe(true)

    const atGateway = () =>
      new ShapeRunner(elsewhere.gateway.server).read(organisationSettingsShape, { id })

    await vi.waitFor(async () =>
      expect((await atGateway())._unsafeUnwrap()).toEqual([{ id, locale: 'es' }]),
    )

    // Ann's leading tab pulls it.
    const storage = memoryStorage()
    const bus = new Set<FakeHintChannel>()
    const databases = browserDatabases({ tenants: true })
    const locks = new FakeLocks()

    signedIn(storage, admin)

    const world = await openTestWorld({
      storage,
      gateway: elsewhere.gateway,
      hints: bus,
      databases,
      locks,
    })

    worlds.push(world)
    expect((await world.session.restore()).isOk()).toBe(true)

    const engine = await leadingEngine(world)

    await engine.caughtUp(tenantRegionId('acme'), 30_000)
    expect(await rowsOf(world, 'acme')).toEqual([{ id, locale: 'es' }])

    const caughtUpOn = regionDocOf(world, 'acme')

    // Another tab of her browser resets the organisation's region and says so: the view reopens
    // its document empty, while the engine still holds the one it caught up on.
    const shared = (
      await (databases.openTenant ?? expect.unreachable('shared databases'))(
        ann.identity.id,
        'acme',
      )
    )._unsafeUnwrap()
    const resetting = (
      await RegionDoc.open(shared, { kind: 'tenant', id: tenantRegionId('acme') })
    )._unsafeUnwrap()

    ;(await replaceRegionDoc(shared, resetting, 'reset'))._unsafeUnwrap().close()
    syncHints(new FakeHintChannel(bus)).post('reset')
    await vi.waitFor(() => expect(regionDocOf(world, 'acme')).not.toBe(caughtUpOn))

    const reopened = regionDocOf(world, 'acme')

    reopened.doc.setPeerId(2n)
    expect(await rowsOf(world, 'acme')).toEqual([])

    // The start asks the engine, which answers from the old document, and creates on the new one.
    const executedOn: object[] = []
    const pulledAt: number[] = []
    const succeeded: boolean[] = []

    organisationStarts(
      depsOf(world, engine, locks, undefined, { executedOn, pulledAt, succeeded }),
    ).syncState({ leader: true, channel: 'up' })
    await vi.waitFor(() => expect(succeeded).toEqual([true]))
    expect(executedOn).toEqual([reopened])
    expect(pulledAt).toEqual([0])

    // Once synced, the row keeps the language the gateway held, here, there and at the gateway.
    await vi.waitFor(async () =>
      expect(await rowsOf(world, 'acme')).toEqual([{ id, locale: 'es' }]),
    )
    await engine.settled(30_000)
    // The gateway took the create as it was: nothing is left to send, nothing was refused, and
    // no reload brought the language back.
    expect(
      (await (world.session.space() ?? expect.unreachable('open')).unsent())._unsafeUnwrap(),
    ).toBe(false)
    expect(elsewhere.gateway.stub.rejections()).toBe(0)
    expect(world.published).toEqual([])
    expect((await atGateway())._unsafeUnwrap()).toEqual([{ id, locale: 'es' }])
    await vi.waitFor(async () =>
      expect(await rowsOf(elsewhere, 'acme')).toEqual([{ id, locale: 'es' }]),
    )
  })
})
