import { errAsync, okAsync, ResultAsync } from 'neverthrow'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  type AuthUser,
  type DataError,
  dataError,
  type LocalDb,
  ShapeRunner,
} from '@workspace/data'
import { interceptQueries, openTestDb, readSchema } from '@workspace/data/testing'
import { replicaSchema } from '@workspace/database/replica-schema'
import {
  type IdentityId,
  identityIdFactory,
  profileIdFactory,
  tenantIdFactory,
} from '@workspace/ids'
import { CONTRACT_ROLES } from '@workspace/kernel'
import { privateRegionId, RegionDoc, replaceRegionDoc } from '@workspace/replica'
import type { ClientMessage, Membership, MembershipGeneration } from '@workspace/replica/protocol'
import type { RowTransport } from '@workspace/replica/rows'
import { leadership, lockName, type SyncTransport, syncHints } from '@workspace/replica/sync'
import {
  FakeHintChannel,
  FakeLocks,
  type GatewayStub,
  gatewayStub,
  type ManualClock,
  manualClock,
  type StubTransport,
} from '@workspace/replica/testing'

import { profileCommands } from '../../features/user/presentation/pages/profile/profile.model.gen'
import { createSettings, settingsIdOf, settingsShape } from '../__fixtures__/organisation-settings'
import { createProfile, profileById } from '../__fixtures__/profile'
import { QueryTracker } from '../__fixtures__/query-tracker'
import type { TenantDatabaseInventory } from '../retained-tenant-databases'

import type { SyncState } from './leading-engine'
import { openIdentitySpace } from './open'
import type { IdentitySpace } from './space'

const ann: AuthUser = { id: identityIdFactory.create(), email: 'ann@example.test' }

const acme: Membership = {
  tenant: { id: tenantIdFactory.create(), key: 'acme', name: 'Acme' },
  role: CONTRACT_ROLES.admin,
  generation: { at: '2026-12-09T10:00:00Z', id: 'mbr_acme' },
}

const globex: Membership = {
  tenant: { id: tenantIdFactory.create(), key: 'globex', name: 'Globex' },
  role: CONTRACT_ROLES.member,
  generation: { at: '2026-12-09T10:00:00Z', id: 'mbr_globex' },
}

/** Ann in Globex as its admin, for a write the gateway takes from an admin only. */
const globexAsAdmin: Membership = { ...globex, role: CONTRACT_ROLES.admin }

/** How long a test waits for the sync to settle; the manual clock never gets there on its own. */
const SETTLE_MS = 60_000

interface Gateway {
  readonly stub: GatewayStub
  readonly clock: ManualClock
  readonly server: LocalDb
}

/** One browser: the store its tabs share, the lock they compete for, the channel of their hints. */
interface Browser {
  readonly store: LocalDb
  readonly locks: FakeLocks | undefined
  readonly bus: Set<FakeHintChannel>
}

interface Tab {
  readonly space: IdentitySpace
  readonly states: SyncState[]
  readonly errors: DataError[]
  /** The channels the tab's engines opened to the gateway, newest last. */
  readonly transports: StubTransport[]
}

/** The organisation databases a space opened and deleted, by key. */
interface TenantDatabases {
  readonly open: (identity: IdentityId, key: string) => ResultAsync<LocalDb, DataError>
  readonly opened: string[]
  readonly destroyed: string[]
}

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup()
  }
})

/** The gateway stub, welcoming every device with `memberships`; its database projects both kinds of region. */
/** A gateway stub; its database answers each query `lateMs` late, as a gateway under load would. */
async function openGateway(
  memberships: readonly Membership[] = [],
  lateMs = 0,
  /** Counts the gateway's queries, for a test that drives the clock only while none is in flight. */
  queries?: QueryTracker,
): Promise<Gateway> {
  const clock = manualClock()
  const schema = `${readSchema('directory')}\n${readSchema('tenant')}`
  const opened = (await openTestDb({ schema }))._unsafeUnwrap()
  const server =
    lateMs > 0
      ? interceptQueries(opened, () => new Promise<void>((resolve) => setTimeout(resolve, lateMs)))
      : opened
  const stub = gatewayStub({
    local: queries ? queries.wrap(server) : server,
    schema: replicaSchema,
    clock,
    memberships,
  })

  cleanups.push(async () => {
    await stub.close()
    await server.close()
  })

  return { stub, clock, server }
}

async function openBrowser(options: { readonly locks?: boolean } = {}): Promise<Browser> {
  const store = (await openTestDb())._unsafeUnwrap()

  cleanups.push(() => store.close())

  return {
    store,
    locks: options.locks === false ? undefined : new FakeLocks(),
    bus: new Set(),
  }
}

/** Each organisation's database on its own in-memory engine, with the tenant schema. */
function tenantDatabases(): TenantDatabases {
  const opened: string[] = []
  const destroyed: string[] = []

  return {
    opened,
    destroyed,
    open: (_identity, key) =>
      openTestDb({ schema: readSchema('tenant'), database: 'tenant' }).map((local): LocalDb => {
        opened.push(key)

        return {
          ...local,
          destroy: async () => {
            destroyed.push(key)
            await local.destroy()
          },
        }
      }),
  }
}

/**
 * An inventory of organisation databases in memory, holding `keys` to begin with, and the
 * memberships saved for the identity, none to begin with.
 */
function inventory(keys: readonly string[] = []): TenantDatabaseInventory & {
  readonly held: Set<string>
  /** Saves `memberships` for the identity, as a tab that heard them does. */
  save(memberships: readonly Membership[]): void
} {
  const held = new Set(keys)
  const generations = new Map<string, MembershipGeneration>()
  let saved: readonly Membership[] = []

  return {
    held,
    save: (memberships) => {
      saved = memberships
    },
    savedMemberships: () => saved,
    keys: () => [...held].sort(),
    generationOf: (key) => (held.has(key) ? generations.get(key) : undefined),
    add: (added) => {
      for (const { tenant, generation } of added) {
        if (!held.has(tenant.key)) {
          held.add(tenant.key)
          generations.set(tenant.key, generation)
        }
      }
    },
    record: (key, generation) => {
      held.add(key)
      generations.set(key, generation)
    },
    drop: (dropped) => {
      for (const key of dropped) {
        held.delete(key)
      }
    },
  }
}

/**
 * Passes everything through to `transport`, keeping what the device sent: what the transport
 * took, not a message it refused while the channel was not up yet.
 */
function recording(
  transport: SyncTransport & RowTransport,
  sent: ClientMessage[],
): SyncTransport & RowTransport {
  return {
    sendRow: (message) => transport.sendRow(message),
    onRowMessage: (listener) => transport.onRowMessage(listener),
    start: () => transport.start(),
    stop: () => transport.stop(),
    reconnect: () => transport.reconnect(),
    send: (message) => {
      const taken = transport.send(message)

      if (taken) {
        sent.push(message)
      }

      return taken
    },
    onMessage: (listener) => transport.onMessage(listener),
    onChannel: (listener) => transport.onChannel(listener),
    onEnded: (listener) => transport.onEnded(listener),
  }
}

/** The regions a device subscribed to, in the order it asked. */
function subscribed(sent: readonly ClientMessage[] | undefined): string[] {
  return (sent ?? []).flatMap((message) => (message.type === 'subscribe' ? [message.region] : []))
}

/**
 * A tab of the browser: its own view of the shared store, with its own change events, as each tab
 * opens the store itself. Its queries answer `lateMs` late, as a tab of a loaded browser's would,
 * pass through `wrap`, and closing it runs `close`, which does nothing by default.
 */
async function openTab(
  gateway: Gateway,
  browser: Browser,
  options: {
    readonly lateMs?: number
    readonly wrap?: (local: LocalDb) => LocalDb
    readonly close?: () => Promise<void>
  } = {},
): Promise<Tab> {
  const states: SyncState[] = []
  const errors: DataError[] = []
  const transports: StubTransport[] = []
  const lateMs = options.lateMs ?? 0
  const late =
    lateMs > 0
      ? interceptQueries(
          browser.store,
          () => new Promise<void>((resolve) => setTimeout(resolve, lateMs)),
        )
      : browser.store
  const store = options.wrap ? options.wrap(late) : late
  const view: LocalDb = {
    ...store,
    changes: new EventTarget(),
    close: options.close ?? (async () => {}),
    destroy: async () => {},
  }
  const space = (
    await openIdentitySpace({
      identity: ann,
      openLocal: () => okAsync(view),
      openTenantLocal: tenantDatabases().open,
      deleteTenantLocal: () => okAsync(undefined),
      tenantDatabases: inventory(),
      memberships: [],
      tenant: undefined,
      schema: replicaSchema,
      transport: () => {
        const transport = gateway.stub.transport(ann.id)

        transports.push(transport)

        return transport
      },
      leadership: browser.locks ? leadership(browser.locks, lockName(ann.id)) : undefined,
      locks: new FakeLocks(),
      hints: syncHints(new FakeHintChannel(browser.bus)),
      clock: gateway.clock,
      onState: (state) => states.push(state),
      onError: (error) => errors.push(error),
    })
  )._unsafeUnwrap()

  cleanups.push(() => space.close())

  return { space, states, errors, transports }
}

/** A leading space of Ann's with `memberships`, the first by key current, its own store unless `local` is given. */
async function openSpace(
  gateway: Gateway,
  options: {
    readonly memberships: readonly Membership[]
    readonly online?: boolean
    readonly local?: LocalDb
    /** Opens the organisations' databases in place of `tenants`, which then opens none. */
    readonly openTenantLocal?: TenantDatabases['open']
    /** The organisation databases the device holds for Ann to begin with, by key. */
    readonly held?: readonly string[]
    /** Counts the queries of the space's databases, its own and each organisation's. */
    readonly queries?: QueryTracker
  },
) {
  const tenants = tenantDatabases()
  const tracked = (local: LocalDb) => (options.queries ? options.queries.wrap(local) : local)
  const errors: DataError[] = []
  const sent: ClientMessage[][] = []
  /** The organisation databases deleted while not open, by key. */
  const deleted: string[] = []
  const held = inventory(options.held)
  const space = (
    await openIdentitySpace({
      identity: ann,
      openLocal: () => (options.local ? okAsync(options.local) : openTestDb()).map(tracked),
      openTenantLocal: (identity, key) =>
        (options.openTenantLocal ?? tenants.open)(identity, key).map(tracked),
      deleteTenantLocal: (_identity, key) => {
        deleted.push(key)

        return okAsync(undefined)
      },
      tenantDatabases: held,
      memberships: options.memberships,
      tenant: undefined,
      schema: replicaSchema,
      transport: () => {
        const transport = gateway.stub.transport(ann.id)
        const mine: ClientMessage[] = []

        sent.push(mine)

        if (options.online === false) {
          transport.goOffline()
        }

        return recording(transport, mine)
      },
      leadership: leadership(new FakeLocks(), lockName(ann.id)),
      locks: new FakeLocks(),
      hints: syncHints(undefined),
      clock: gateway.clock,
      onState: () => {},
      onError: (error) => errors.push(error),
    })
  )._unsafeUnwrap()

  cleanups.push(() => space.close())
  await vi.waitFor(() => expect(space.sync).toBeDefined())

  return { space, tenants, errors, sent, deleted, inventory: held.held, saveMemberships: held.save }
}

/** Waits until the leader's engine has nothing left to send or hear. */
async function settled(space: IdentitySpace): Promise<void> {
  await (space.sync ?? expect.unreachable('the space leads')).settled(SETTLE_MS)
}

/**
 * The settings row of the organisation `key` with a language: a write in that organisation's
 * tenant region, which the gateway takes from an admin only.
 */
const settingsOf = (key: string, locale: 'en' | 'es') => ({ id: settingsIdOf(key), locale })

/** The head of a region on the gateway: how many batches it accepted into it. */
async function headOf(gateway: Gateway, region: string): Promise<number | undefined> {
  return (await gateway.stub.hub.heads([region]))._unsafeUnwrap()[0]?.head
}

/** Takes the leading tab's channel down. */
function leaderOffline(leader: Tab): void {
  ;(leader.transports.at(-1) ?? expect.unreachable('the leader connected')).goOffline()
}

/** Resets Ann's private region on the browser's store, as a tab whose rollback was refused again does. */
async function resetPrivateRegion(browser: Browser): Promise<void> {
  const ref = { kind: 'private', id: privateRegionId(ann.id) } as const
  const doc = (await RegionDoc.open(browser.store, ref))._unsafeUnwrap()

  ;(await replaceRegionDoc(browser.store, doc, 'reset'))._unsafeUnwrap().close()
}

const leading = (tab: Tab) => vi.waitFor(() => expect(tab.space.sync).toBeDefined())

/** How long a tab may take to reopen a region another tab reset, on a loaded machine too. */
const REOPEN_WAIT = { timeout: 10_000 } as const

/** A test that waits on reopens: room for both waits, so a failure says what it waited for. */
const REOPEN_TEST_MS = 25_000

/**
 * Counts the region loads a tab makes from the store (opening or reopening a region), and tells
 * when the tab's earlier work, a catch-up above all, has ended.
 */
function countingRegionLoads() {
  const state = { loads: 0 }
  const queries = new QueryTracker()
  const wrap = (local: LocalDb) =>
    queries.wrap(
      interceptQueries(local, (text) => {
        if (text.includes('FROM _replica_snapshot')) {
          state.loads += 1
        }
      }),
    )
  /** Resolves once the tab has no query in flight, and none follows on the next turn. */
  const quiet = async () => {
    await queries.idle()
    await new Promise((resolve) => setTimeout(resolve, 0))
    await queries.idle()
  }

  return { wrap, state, quiet }
}

/**
 * Writes into `tab`, which began to reopen its region on its own: a write refused while the
 * region reopens (being reloaded) makes no change and is tried again; any other failure, a write
 * into a stale copy above all, fails the test.
 */
async function writeOnceReopened(tab: Tab): Promise<void> {
  const failed: DataError[] = []

  await vi.waitFor(async () => {
    const written = await tab.space.writePath.run(createProfile, profile('Bea'))

    if (written.isErr()) {
      failed.push(written.error)
    }

    expect(written.isOk()).toBe(true)
  }, REOPEN_WAIT)
  expect(
    failed.filter(
      (error) =>
        error.code !== 'data:WRITE_REJECTED' || !error.message.endsWith('is being reloaded'),
    ),
  ).toEqual([])
}

const profile = (name: string) => ({
  id: profileIdFactory.create(),
  identity: ann.id,
  name,
  email: ann.email,
})

describe('openIdentitySpace', () => {
  it("opens the identity's own database and region", async () => {
    const gateway = await openGateway()
    const local = (await openTestDb())._unsafeUnwrap()
    const asked: string[] = []
    const space = (
      await openIdentitySpace({
        identity: ann,
        openLocal: (identity) => {
          asked.push(identity)

          return okAsync(local)
        },
        openTenantLocal: tenantDatabases().open,
        deleteTenantLocal: () => okAsync(undefined),
        tenantDatabases: inventory(),
        memberships: [],
        tenant: undefined,
        schema: replicaSchema,
        transport: () => gateway.stub.transport(ann.id),
        leadership: leadership(new FakeLocks(), lockName(ann.id)),
        locks: new FakeLocks(),
        hints: syncHints(undefined),
        clock: gateway.clock,
        onState: () => {},
        onError: (error) => expect.unreachable(error.message),
      })
    )._unsafeUnwrap()
    const written = profile('Ann')

    cleanups.push(() => space.close())

    expect(asked).toEqual([ann.id])
    expect(space.identity).toEqual(ann)
    expect((await space.writePath.run(createProfile, written)).isOk()).toBe(true)
    expect((await space.flush()).isOk()).toBe(true)
    expect(
      (await space.runner.read(profileById, { id: written.id }))._unsafeUnwrap(),
    ).toMatchObject({ name: 'Ann' })
    expect((await space.unsent())._unsafeUnwrap()).toBe(true)
  })

  it('runs the sync engine only while this tab leads', async () => {
    const gateway = await openGateway()
    const browser = await openBrowser()
    const first = await openTab(gateway, browser)
    const second = await openTab(gateway, browser)

    await leading(first)
    await vi.waitFor(() => expect(first.states.at(-1)).toEqual({ leader: true, channel: 'up' }))

    expect(second.space.sync).toBeUndefined()
    expect(second.states.at(-1)).toEqual({ leader: false, channel: 'down' })

    await first.space.close()

    await leading(second)
    expect(first.space.sync).toBeUndefined()
    expect(first.states.at(-1)).toEqual({ leader: false, channel: 'down' })
    await vi.waitFor(() => expect(second.states.at(-1)).toEqual({ leader: true, channel: 'up' }))
  })

  it('a follower imports what the leader wrote after a settled hint', async () => {
    const gateway = await openGateway()
    const browser = await openBrowser()
    const leader = await openTab(gateway, browser)
    const follower = await openTab(gateway, browser)
    const elsewhere = await openTab(gateway, await openBrowser())
    const written = profile('Ann')
    const seen: Array<string | undefined> = []

    await leading(leader)
    await leading(elsewhere)

    // The follower's own write comes first in the log, so its catch-up later reads it again.
    expect((await follower.space.writePath.run(createProfile, written)).isOk()).toBe(true)
    await vi.waitFor(async () =>
      expect(
        (await elsewhere.space.runner.read(profileById, { id: written.id }))._unsafeUnwrap(),
      ).toMatchObject({ name: 'Ann' }),
    )

    const stop = follower.space.runner.watch(profileById, { id: written.id }, (tree) =>
      seen.push(tree?.name),
    )

    await vi.waitFor(() => expect(seen).toContain('Ann'))

    // Another device writes; this browser's leader imports it and hints the follower, whose
    // own projection then announces the record to the follower's readers.
    expect(
      (
        await elsewhere.space.writePath.run(profileCommands.updateName, {
          id: written.id,
          name: 'Bea',
        })
      ).isOk(),
    ).toBe(true)

    await vi.waitFor(() => expect(seen.at(-1)).toBe('Bea'))
    stop()
    expect([...leader.errors, ...follower.errors, ...elsewhere.errors]).toEqual([])
  })

  it("a follower's write reaches the gateway through the leader", async () => {
    const gateway = await openGateway()
    const browser = await openBrowser()
    const leader = await openTab(gateway, browser)
    const follower = await openTab(gateway, browser)
    const elsewhere = await openTab(gateway, await openBrowser())
    const written = profile('Cid')

    await leading(leader)
    await leading(elsewhere)

    expect((await follower.space.writePath.run(createProfile, written)).isOk()).toBe(true)

    await vi.waitFor(async () =>
      expect(
        (await elsewhere.space.runner.read(profileById, { id: written.id }))._unsafeUnwrap(),
      ).toMatchObject({ name: 'Cid' }),
    )
    await vi.waitFor(async () =>
      expect((await follower.space.unsent())._unsafeUnwrap()).toBe(false),
    )
  })

  // The other tab reprojects the shared store too, so the old record can vanish while this tab
  // still reopens and refuses writes: the test waits until the follower takes one again.
  it.each([0, 30])(
    'a follower reopens a region another tab reset when it hears so (the follower %i ms late)',
    async (lateMs) => {
      const gateway = await openGateway()
      const browser = await openBrowser()
      const leader = await openTab(gateway, browser)
      const loads = countingRegionLoads()
      const follower = await openTab(gateway, browser, { lateMs, wrap: loads.wrap })
      const written = profile('Ann')

      await leading(leader)
      expect((await leader.space.writePath.run(createProfile, written)).isOk()).toBe(true)
      await vi.waitFor(async () =>
        expect(
          (await follower.space.runner.read(profileById, { id: written.id }))._unsafeUnwrap(),
        ).toMatchObject({ name: 'Ann' }),
      )

      // Offline, the leader does not load the region again from the server meanwhile.
      // The leader's sync and the follower's earlier catch-up end first: a late import of the leader
      // (its `settled` hint) or a catch-up still under way could find the copy reset and reopen
      // the follower, and the hint would then prove nothing.
      await settled(leader.space)
      leaderOffline(leader)
      await loads.quiet()

      const loaded = loads.state.loads

      await resetPrivateRegion(browser)
      syncHints(new FakeHintChannel(browser.bus)).post('reset')

      // The follower loads the region again before anything is written into it.
      await vi.waitFor(() => expect(loads.state.loads).toBeGreaterThan(loaded), REOPEN_WAIT)
      await vi.waitFor(async () =>
        expect(
          (await follower.space.runner.read(profileById, { id: written.id }))._unsafeUnwrap(),
        ).toBeUndefined(),
      )
      await writeOnceReopened(follower)
    },
    REOPEN_TEST_MS,
  )

  it(
    'a tab that missed the hint reopens the region at its next catch-up',
    async () => {
      const gateway = await openGateway()
      const browser = await openBrowser()
      const leader = await openTab(gateway, browser)
      const loads = countingRegionLoads()
      const follower = await openTab(gateway, browser, { wrap: loads.wrap })
      const written = profile('Ann')

      await leading(leader)
      expect((await leader.space.writePath.run(createProfile, written)).isOk()).toBe(true)
      await vi.waitFor(async () =>
        expect(
          (await follower.space.runner.read(profileById, { id: written.id }))._unsafeUnwrap(),
        ).toMatchObject({ name: 'Ann' }),
      )

      // The leader's sync and the follower's earlier catch-up end first, so only the journal hint
      // below has it look.
      await settled(leader.space)
      leaderOffline(leader)
      await loads.quiet()

      const loaded = loads.state.loads

      await resetPrivateRegion(browser)
      syncHints(new FakeHintChannel(browser.bus)).post('journal')

      // Its catch-up finds the copy reset and has the follower load the region again, before
      // anything is written into it.
      await vi.waitFor(() => expect(loads.state.loads).toBeGreaterThan(loaded), REOPEN_WAIT)
      await vi.waitFor(async () =>
        expect(
          (await follower.space.runner.read(profileById, { id: written.id }))._unsafeUnwrap(),
        ).toBeUndefined(),
      )
      // The leader reprojects the shared store too, so the old record can vanish while this tab
      // still reopens and refuses writes.
      await writeOnceReopened(follower)
    },
    REOPEN_TEST_MS,
  )

  it('the leader reloads a region whose rollback the gateway refused again, and its follower reopens it', async () => {
    const gateway = await openGateway()
    const browser = await openBrowser()
    const leader = await openTab(gateway, browser)
    const follower = await openTab(gateway, browser)
    const written = profile('Ann')

    await leading(leader)
    gateway.stub.rejectEverything()
    expect((await leader.space.writePath.run(createProfile, written)).isOk()).toBe(true)

    // The server holds nothing of the region: both tabs end with what it holds.
    await vi.waitFor(async () => {
      expect(leader.errors.map((error) => error.code)).toEqual([
        'data:PUSH_REJECTED',
        'data:REGION_RELOADED',
      ])
      expect((await leader.space.unsent())._unsafeUnwrap()).toBe(false)
      expect(
        (await leader.space.runner.read(profileById, { id: written.id }))._unsafeUnwrap(),
      ).toBeUndefined()
      expect(
        (await follower.space.runner.read(profileById, { id: written.id }))._unsafeUnwrap(),
      ).toBeUndefined()
    })
    // The follower writes into the reloaded region once it reopened it: a write into the copy
    // that was dropped, or while it reopens, is refused, and the first has it reopen.
    await vi.waitFor(async () =>
      expect((await follower.space.writePath.run(createProfile, profile('Bea'))).isOk()).toBe(true),
    )
  })

  it('does not sync without Web Locks and says which capability is missing', async () => {
    const gateway = await openGateway()
    const tab = await openTab(gateway, await openBrowser({ locks: false }))

    expect(tab.space.sync).toBeUndefined()
    expect(tab.states).toEqual([{ leader: false, channel: 'down' }])
    expect(tab.errors.map((error) => error.code)).toEqual(['data:SYNC_STOPPED'])
    expect(tab.errors[0]?.message).toMatch(/Web Locks/)
  })

  it('destroy deletes the store', async () => {
    const gateway = await openGateway()
    const local = (await openTestDb())._unsafeUnwrap()
    const destroy = vi.spyOn(local, 'destroy')
    const space = (
      await openIdentitySpace({
        identity: ann,
        openLocal: () => okAsync(local),
        openTenantLocal: tenantDatabases().open,
        deleteTenantLocal: () => okAsync(undefined),
        tenantDatabases: inventory(),
        memberships: [],
        tenant: undefined,
        schema: replicaSchema,
        transport: () => gateway.stub.transport(ann.id),
        leadership: leadership(new FakeLocks(), lockName(ann.id)),
        locks: new FakeLocks(),
        hints: syncHints(undefined),
        clock: gateway.clock,
        onState: () => {},
        onError: (error) => expect.unreachable(error.message),
      })
    )._unsafeUnwrap()

    expect((await space.writePath.run(createProfile, profile('Ann'))).isOk()).toBe(true)

    await space.destroy()

    expect(destroy).toHaveBeenCalledOnce()
    expect(space.sync).toBeUndefined()
    expect((await space.runner.read(profileById, { id: profile('Ann').id })).isErr()).toBe(true)
  })
})

describe('organisations in the identity space', () => {
  it('opens a database per membership and syncs its region alongside the private one', async () => {
    const gateway = await openGateway([acme])
    const { space, tenants, errors, sent } = await openSpace(gateway, { memberships: [acme] })
    const written = settingsOf('acme', 'en')

    await settled(space)

    expect(tenants.opened).toEqual(['acme'])
    expect(space.tenants()).toEqual(['acme'])
    expect(space.currentTenant()).toBe('acme')
    expect(subscribed(sent.at(-1))).toEqual([`identity:${ann.id}`, 'tenant:acme'])

    expect((await space.writePath.run(createSettings, written)).isOk()).toBe(true)
    await settled(space)

    expect((await space.runner.read(settingsShape, {}))._unsafeUnwrap()).toEqual([written])
    expect(await headOf(gateway, 'tenant:acme')).toBe(1)
    expect((await new ShapeRunner(gateway.server).read(settingsShape, {}))._unsafeUnwrap()).toEqual(
      [written],
    )
    expect(errors).toEqual([])
  })

  // A gateway that welcomes late leaves the engine trying to subscribe before its channel is up:
  // those sends are refused, and only what went out counts.
  it.each([0, 20])(
    'setMemberships with a new organisation opens its database and the engine syncs it (the gateway %i ms late)',
    async (lateMs) => {
      const gateway = await openGateway([acme, globexAsAdmin], lateMs)
      const { space, tenants, errors, sent } = await openSpace(gateway, { memberships: [acme] })

      await settled(space)

      const before = space.sync

      await space.setMemberships([acme, globexAsAdmin])

      expect(tenants.opened).toEqual(['acme', 'globex'])
      expect(space.tenants()).toEqual(['acme', 'globex'])
      expect(space.currentTenant()).toBe('acme')
      expect(space.sync).toBeDefined()
      expect(space.sync).not.toBe(before)

      space.selectTenant('globex')

      expect(space.currentTenant()).toBe('globex')
      expect((await space.writePath.run(createSettings, settingsOf('globex', 'en'))).isOk()).toBe(
        true,
      )
      await settled(space)

      expect(subscribed(sent.at(-1))).toEqual([
        `identity:${ann.id}`,
        'tenant:acme',
        'tenant:globex',
      ])
      expect(await headOf(gateway, 'tenant:globex')).toBe(1)
      expect(await headOf(gateway, 'tenant:acme')).toBe(0)
      expect(errors).toEqual([])
    },
  )

  it('setMemberships without an organisation closes and deletes its database and stops syncing it', async () => {
    const gateway = await openGateway([acme])
    const { space, tenants, errors, sent } = await openSpace(gateway, { memberships: [acme] })

    await settled(space)
    await space.setMemberships([])

    expect(tenants.destroyed).toEqual(['acme'])
    expect(space.tenants()).toEqual([])
    expect(space.currentTenant()).toBeUndefined()

    await settled(space)

    expect(subscribed(sent.at(-1))).toEqual([`identity:${ann.id}`])
    expect((await space.runner.read(settingsShape, {}))._unsafeUnwrapErr().message).toBe(
      'no organisation is selected',
    )
    expect(errors).toEqual([])
  })

  it('replaces the engine a sign-out drains through when the memberships change meanwhile, which ends the sign-out offline', async () => {
    const gateway = await openGateway([acme])
    const { space, errors, tenants } = await openSpace(gateway, { memberships: [acme] })

    await settled(space)

    const draining = space.sync

    // A push of the private region stays unanswered: the sign-out drains it.
    void gateway.stub.swallowNextPush()
    expect((await space.writePath.run(createProfile, profile('Ann'))).isOk()).toBe(true)

    let outcome: string | undefined
    const signingOut = space.signOut({ online: true }).then((answered) => {
      outcome = answered
    })

    // The identity leaves the organisation meanwhile: a new engine of the regions left takes over.
    await space.setMemberships([])
    expect(tenants.destroyed).toEqual(['acme'])
    expect(space.sync).not.toBe(draining)

    while (outcome === undefined) {
      await gateway.clock.advance(1_000)
      await new Promise((resolve) => setTimeout(resolve, 0))
    }

    await signingOut
    // The sign-out did not reach the gateway: the session signs out locally, or asks first.
    expect(outcome).toBe('offline')
    expect(errors).toEqual([])
  })

  it.each([0, 100])(
    'stops the old engine when a change of memberships replaces it: its channel sends nothing more (the gateway %i ms late)',
    async (lateMs) => {
      // The clock moves only while no query of the gateway or the space is in flight.
      const queries = new QueryTracker()
      const gateway = await openGateway([acme, globex], lateMs, queries)
      const { space, sent, errors } = await openSpace(gateway, { memberships: [acme], queries })

      await settled(space)

      const old = sent.at(-1) ?? expect.unreachable('the leader connected')

      await space.setMemberships([acme, globex])
      await settled(space)

      const before = old.length
      const current = sent.at(-1) ?? expect.unreachable('the new engine connected')
      const sentByCurrent = current.length
      const probes = () => current.filter((message) => message.type === 'probe').length
      const probedBefore = probes()

      // A full cadence interval: a running engine probes and passes on its own, an old one left
      // running would too. The new engine also pushes a write.
      expect((await space.writePath.run(createProfile, profile('Ann'))).isOk()).toBe(true)

      // A second at a time, once no query is in flight: each probe and push is answered before
      // its 30-second answer timeout, as with a real clock.
      for (let second = 0; second < 300; second += 1) {
        await queries.idle()
        await gateway.clock.advance(1_000)
        await new Promise((resolve) => setTimeout(resolve, 0))
      }

      await settled(space)

      expect(sent).toHaveLength(2)
      expect(old).toHaveLength(before)
      expect(current.length).toBeGreaterThan(sentByCurrent)
      expect(probes()).toBeGreaterThan(probedBefore)
      expect(subscribed(sent.at(-1))).toEqual(
        expect.arrayContaining(['tenant:acme', 'tenant:globex', privateRegionId(ann.id)]),
      )
      expect(errors).toEqual([])
    },
  )

  it('opens without an organisation whose database does not open, reports it, and opens it at the next change', async () => {
    const gateway = await openGateway([acme])
    const tenants = tenantDatabases()
    let broken = true
    const { space, errors } = await openSpace(gateway, {
      memberships: [acme],
      openTenantLocal: (identity, key) =>
        broken
          ? errAsync(dataError('data:OPEN_FAILED', 'the organisation database does not open'))
          : tenants.open(identity, key),
    })

    // Acme stays a membership, unavailable on this device: its region is not synced, and the
    // changes its database may hold count as unsent, since nobody can read them.
    expect(space.memberships()).toEqual([acme])
    expect(space.tenants()).toEqual([])
    expect(space.currentTenant()).toBeUndefined()
    expect(errors.splice(0).map(({ code }) => code)).toEqual(['data:OPEN_FAILED'])
    expect((await space.unsent())._unsafeUnwrap()).toBe(true)

    broken = false
    await space.setMemberships([acme])

    expect(space.tenants()).toEqual(['acme'])
    expect(space.currentTenant()).toBe('acme')
    expect((await space.unsent())._unsafeUnwrap()).toBe(false)
    await expect(space.close()).resolves.toBeUndefined()
  })

  it('reports a change of memberships that fails, runs the next one and still closes', async () => {
    const gateway = await openGateway([acme])
    const tenants = tenantDatabases()
    const failure = new Error('the browser would not open the database')
    const { space, errors } = await openSpace(gateway, {
      memberships: [],
      openTenantLocal: (identity, key) =>
        key === 'globex'
          ? new ResultAsync<LocalDb, DataError>(Promise.reject(failure))
          : tenants.open(identity, key),
    })

    await space.setMemberships([globex])

    expect(errors.map(({ code, cause }) => [code, cause])).toEqual([['data:OPEN_FAILED', failure]])
    expect(space.tenants()).toEqual([])

    await space.setMemberships([acme])

    expect(tenants.opened).toEqual(['acme'])
    expect(space.tenants()).toEqual(['acme'])
    await expect(space.close()).resolves.toBeUndefined()
  })

  it('destroy deletes the private database and every tenant database', async () => {
    const gateway = await openGateway([acme, globex])
    const local = (await openTestDb())._unsafeUnwrap()
    const destroy = vi.spyOn(local, 'destroy')
    const { space, tenants } = await openSpace(gateway, { memberships: [acme, globex], local })

    await space.destroy()

    expect(destroy).toHaveBeenCalledOnce()
    expect([...tenants.destroyed].sort()).toEqual(['acme', 'globex'])
    expect(space.sync).toBeUndefined()
  })

  it('counts the databases it opens, and deletes those the device holds of organisations the identity left', async () => {
    const gateway = await openGateway([acme, globex])
    const { space, deleted, inventory, errors } = await openSpace(gateway, {
      memberships: [acme],
      held: ['globex', 'initech'],
    })

    // Globex and Initech were kept from an earlier session: Ann no longer belongs to them.
    await vi.waitFor(() => expect([...deleted].sort()).toEqual(['globex', 'initech']))
    expect([...inventory]).toEqual(['acme'])

    await space.setMemberships([acme, globex])

    expect([...inventory].sort()).toEqual(['acme', 'globex'])

    await space.setMemberships([globex])

    // Acme was open: the space deleted it itself, not as a database it does not hold open.
    expect(deleted).toEqual(['globex', 'initech'])
    expect([...inventory]).toEqual(['globex'])
    expect(errors).toEqual([])
  })

  it('keeps a counted database of a membership another tab saved, though the list this tab follows lacks it', async () => {
    const gateway = await openGateway([acme, globex])
    const { space, deleted, inventory, saveMemberships, errors } = await openSpace(gateway, {
      memberships: [acme],
    })

    // Another tab heard Ann join Globex: it saved the memberships, then counted Globex's database.
    saveMemberships([acme, globex])
    inventory.add('globex')

    // This tab still follows a list without Globex.
    await space.setMemberships([acme])

    expect(deleted).toEqual([])
    expect([...inventory].sort()).toEqual(['acme', 'globex'])

    // Once the saved memberships lack Globex too, its database goes.
    saveMemberships([acme])
    await space.setMemberships([acme])

    expect(deleted).toEqual(['globex'])
    expect([...inventory]).toEqual(['acme'])
    expect(errors).toEqual([])
  })

  it('destroy deletes the databases the device holds that are not open, and counts none any more', async () => {
    const gateway = await openGateway([acme])
    const failure = new Error('the browser would not open the database')
    const tenants = tenantDatabases()
    const { space, deleted, inventory, errors } = await openSpace(gateway, {
      memberships: [acme],
      openTenantLocal: (identity, key) =>
        key === 'globex'
          ? new ResultAsync<LocalDb, DataError>(Promise.reject(failure))
          : tenants.open(identity, key),
    })

    // Globex's database does not open: it is no open space, yet the device may hold it.
    await space.setMemberships([acme, globex])
    expect(errors.splice(0).map(({ code }) => code)).toEqual(['data:OPEN_FAILED'])
    expect(space.tenants()).toEqual(['acme'])

    await space.destroy()

    expect(tenants.destroyed).toEqual(['acme'])
    expect(deleted).toEqual(['globex'])
    expect([...inventory]).toEqual([])
  })

  it('unsent counts the outbox of every region', async () => {
    const gateway = await openGateway([acme])
    const { space } = await openSpace(gateway, { memberships: [acme], online: false })

    expect((await space.unsent())._unsafeUnwrap()).toBe(false)
    expect((await space.writePath.run(createSettings, settingsOf('acme', 'en'))).isOk()).toBe(true)
    expect((await space.unsent())._unsafeUnwrap()).toBe(true)
  })

  it('a watch over the tenant region follows the current organisation and leaves one the identity left', async () => {
    const gateway = await openGateway([acme, globex])
    const { space, errors } = await openSpace(gateway, {
      memberships: [acme, globex],
      online: false,
    })
    const trees: string[][] = []
    const reported: DataError[] = []

    expect((await space.writePath.run(createSettings, settingsOf('acme', 'en'))).isOk()).toBe(true)
    space.selectTenant('globex')
    expect((await space.writePath.run(createSettings, settingsOf('globex', 'es'))).isOk()).toBe(
      true,
    )
    space.selectTenant('acme')

    const stop = space.runner.watch(
      settingsShape,
      {},
      (tree) => trees.push(tree.map(({ locale }) => locale ?? 'none')),
      { onError: (error) => reported.push(error) },
    )

    await vi.waitFor(() => expect(trees.at(-1)).toEqual(['en']))

    space.selectTenant('globex')
    await vi.waitFor(() => expect(trees.at(-1)).toEqual(['es']))

    // Globex, current, is left: the watch moves to Acme before Globex's database goes.
    await space.setMemberships([acme])
    await vi.waitFor(() => expect(trees.at(-1)).toEqual(['en']))

    await space.setMemberships([])

    expect(reported.map((error) => error.message)).toEqual(['no organisation is selected'])

    stop()
    expect(errors).toEqual([])
  })

  it('a watch started while no organisation is current reports it once and starts on the first one', async () => {
    const gateway = await openGateway([acme])
    const { space, errors } = await openSpace(gateway, { memberships: [], online: false })
    const trees: string[][] = []
    const reported: DataError[] = []
    const stop = space.runner.watch(
      settingsShape,
      {},
      (tree) => trees.push(tree.map(({ locale }) => locale ?? 'none')),
      { onError: (error) => reported.push(error) },
    )

    expect(reported.map((error) => error.message)).toEqual(['no organisation is selected'])

    await space.setMemberships([acme])

    expect(space.currentTenant()).toBe('acme')
    await vi.waitFor(() => expect(trees.at(-1)).toEqual([]))
    expect((await space.writePath.run(createSettings, settingsOf('acme', 'en'))).isOk()).toBe(true)
    await vi.waitFor(() => expect(trees.at(-1)).toEqual(['en']))
    expect(reported).toHaveLength(1)

    stop()
    expect(errors).toEqual([])
  })
})
