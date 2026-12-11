import { okAsync, ResultAsync } from 'neverthrow'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { type AuthUser, type DataError, type LocalDb, onChange } from '@workspace/data'
import { openTestDb, readSchema } from '@workspace/data/testing'
import { replicaSchema } from '@workspace/database/replica-schema'
import { allocateBoundId, boundIds, identityIdFactory, tenantIdFactory } from '@workspace/ids'
import { CONTRACT_ROLES } from '@workspace/kernel'
import type { Membership, MembershipGeneration } from '@workspace/replica/protocol'
import { leadership, lockName, syncHints } from '@workspace/replica/sync'
import {
  FakeHintChannel,
  FakeLocks,
  type GatewayStub,
  gatewayStub,
  manualClock,
  memoCommands,
  memoSchema,
  memoTable,
} from '@workspace/replica/testing'

import { organisationCommands } from '../../features/organisation/presentation/pages/organisation/organisation.model.gen'
import memoByIdStatement from '../__fixtures__/memo-by-id.surql'
import noteTextStatement from '../__fixtures__/note-text-by-id.surql'
import rowOutboxCountStatement from '../__fixtures__/row-outbox-count.surql'
import type { TenantDatabaseInventory } from '../retained-tenant-databases'

import { openIdentitySpace } from './open'
import type { IdentitySpace } from './space'

/**
 * The rows of an organisation's tables delivered by rows, in an identity's space: a command of
 * such a table is written into the organisation's rows by any tab, the leading tab's row sync
 * sends it, and the tabs read what it applies.
 */

const ann: AuthUser = { id: identityIdFactory.create(), email: 'ann@example.test' }
const acme: Membership = {
  tenant: { id: tenantIdFactory.create(), key: 'acme', name: 'Acme' },
  role: CONTRACT_ROLES.member,
  generation: { at: '2026-12-09T10:00:00Z', id: 'mbr_acme' },
}
const schema = { ...replicaSchema, memo: memoSchema['memo'] ?? expect.unreachable('memo') }
const WAIT = { timeout: 8000 } as const

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup()
  }
})

/** The gateway stub over the tenant schema with `memo`; Ann is a member of acme. */
async function openGateway(): Promise<{ stub: GatewayStub; server: LocalDb }> {
  const server = (
    await openTestDb({
      schema: `${readSchema('directory')}\n${readSchema('tenant')}\n${memoTable}`,
    })
  )._unsafeUnwrap()
  const stub = gatewayStub({ local: server, schema, clock: manualClock(), memberships: [acme] })

  stub.setMemberships(ann.id, { memberships: [acme], revision: 1 })
  cleanups.push(async () => {
    await stub.close()
    await server.close()
  })

  return { stub, server }
}

/**
 * A browser: its Web Locks, its hints between tabs, and one database per organisation that every
 * tab opens, each tab with its own feed of changes, as each tab's engine has.
 */
async function openBrowser() {
  const tenants = new Map<string, LocalDb>()
  const own = (await openTestDb())._unsafeUnwrap()

  cleanups.push(async () => {
    for (const local of tenants.values()) {
      await local.close()
    }

    await own.close()
  })

  return {
    locks: new FakeLocks(),
    bus: new Set<FakeHintChannel>(),
    own,
    tenant: async (key: string): Promise<LocalDb> => {
      const held =
        tenants.get(key) ??
        (
          await openTestDb({ schema: `${readSchema('tenant')}\n${memoTable}`, database: 'tenant' })
        )._unsafeUnwrap()

      tenants.set(key, held)

      return held
    },
  }
}

type Browser = Awaited<ReturnType<typeof openBrowser>>

/** A tab's view of a database every tab shares: the same rows, a feed of changes of its own. */
const tabView = (local: LocalDb, changes: EventTarget): LocalDb => ({
  ...local,
  changes,
  close: async () => {},
  destroy: async () => {},
})

function inventory(): TenantDatabaseInventory {
  const generations = new Map<string, MembershipGeneration>()

  return {
    keys: () => [...generations.keys()].sort(),
    generationOf: (key) => generations.get(key),
    add: (added) => {
      for (const { tenant, generation } of added) {
        if (!generations.has(tenant.key)) {
          generations.set(tenant.key, generation)
        }
      }
    },
    record: (key, generation) => {
      generations.set(key, generation)
    },
    drop: (dropped) => {
      for (const key of dropped) {
        generations.delete(key)
      }
    },
    savedMemberships: () => [],
  }
}

/** A tab of Ann's in `browser`, with acme current; `changes` is its feed of acme's changes. */
async function openTab(
  gateway: { stub: GatewayStub },
  browser: Browser,
  options: { readonly offline?: boolean; readonly device?: string } = {},
) {
  const errors: DataError[] = []
  const changes = new EventTarget()
  const transports: Array<ReturnType<GatewayStub['transport']>> = []
  const space: IdentitySpace = (
    await openIdentitySpace({
      identity: ann,
      openLocal: () => okAsync(tabView(browser.own, new EventTarget())),
      openTenantLocal: (_identity, key) =>
        ResultAsync.fromSafePromise(browser.tenant(key)).map((local) => tabView(local, changes)),
      deleteTenantLocal: () => okAsync(undefined),
      tenantDatabases: inventory(),
      memberships: [acme],
      tenant: 'acme',
      schema,
      transport: () => {
        const transport = gateway.stub.transport(ann.id, options.device)

        if (options.offline === true) {
          transport.goOffline()
        }

        transports.push(transport)

        return transport
      },
      leadership: leadership(browser.locks, lockName(ann.id)),
      locks: browser.locks,
      hints: syncHints(new FakeHintChannel(browser.bus)),
      clock: manualClock(),
      onState: () => {},
      onError: (error) => errors.push(error),
    })
  )._unsafeUnwrap()

  cleanups.push(() => space.close())

  /** The transport the tab's space opened last. */
  const transport = () => transports.at(-1) ?? expect.unreachable('a transport')

  return { space, errors, changes, transport }
}

/** A create of a memo by Ann with `body`, under a fresh id bound to her, and the id. */
async function annCreates(space: IdentitySpace, body: string, seedOf = ann.id): Promise<string> {
  const { id, seed } = await allocateBoundId('mmo', seedOf)

  expect(
    (
      await space.writePath.run(
        memoCommands.create,
        { id, author: ann.id, body },
        { actorId: ann.id, seed },
      )
    ).isOk(),
  ).toBe(true)

  return id
}

/** The memo `id` as the gateway stub's database holds it. */
async function served(server: LocalDb, id: string) {
  const [row] = await server.db.query<[Record<string, unknown> | undefined]>(memoByIdStatement, {
    id,
  })

  return row
}

/** The text of the note `id` as `local` holds it. */
async function noteText(local: LocalDb, id: string): Promise<string | undefined> {
  const [text] = await local.db.query<[string | undefined]>(noteTextStatement, { id })

  return text ?? undefined
}

/** How many commands of acme's rows wait in the browser's outbox. */
async function outboxOf(browser: Browser): Promise<number> {
  const [counts] = await (await browser.tenant('acme')).db.query<
    [Array<{ readonly count: number }>]
  >(rowOutboxCountStatement)

  return counts[0]?.count ?? 0
}

describe('the rows of an organisation in an identity space', () => {
  it('writes a command of a table read by rows into the rows, and the leader sends it once', async () => {
    const gateway = await openGateway()
    const browser = await openBrowser()
    const leader = await openTab(gateway, browser)

    await vi.waitFor(() => expect(leader.space.sync).toBeDefined(), WAIT)

    const id = await annCreates(leader.space, 'hello')

    await leader.space.settled(WAIT.timeout)

    expect(await served(gateway.server, id)).toMatchObject({ body: 'hello', row_version: 1 })
    expect(await outboxOf(browser)).toBe(0)
    expect((await leader.space.unsent())._unsafeUnwrap()).toBe(false)
  })

  it("lands a follower tab's write in the shared outbox, which the leader sends once, across a change of leader", async () => {
    const gateway = await openGateway()
    const browser = await openBrowser()
    const leader = await openTab(gateway, browser)

    await vi.waitFor(() => expect(leader.space.sync).toBeDefined(), WAIT)

    const follower = await openTab(gateway, browser)
    const first = await annCreates(follower.space, 'from the follower')

    await vi.waitFor(async () => expect(await served(gateway.server, first)).toBeDefined(), WAIT)

    // The leader goes; the follower leads and sends what it writes now.
    await leader.space.close()
    await vi.waitFor(() => expect(follower.space.sync).toBeDefined(), WAIT)

    const second = await annCreates(follower.space, 'after the handoff')

    await follower.space.settled(WAIT.timeout)

    expect(await served(gateway.server, first)).toMatchObject({ row_version: 1 })
    expect(await served(gateway.server, second)).toMatchObject({ row_version: 1 })
    expect(await outboxOf(browser)).toBe(0)
  })

  it("has another tab read acme's rows again once the leader applied what the gateway sent", async () => {
    const gateway = await openGateway()
    const browser = await openBrowser()
    const leader = await openTab(gateway, browser)

    await vi.waitFor(() => expect(leader.space.sync).toBeDefined(), WAIT)

    const follower = await openTab(gateway, browser)
    const heard: string[][] = []

    onChange(tabView(await browser.tenant('acme'), follower.changes), (change) =>
      heard.push([...change.tables]),
    )
    await annCreates(leader.space, 'read me')
    await leader.space.settled(WAIT.timeout)

    // A change of the rows names every table of the organisation that goes by rows.
    await vi.waitFor(() => expect(heard.flat()).toContain('memo'), WAIT)
  })

  it('counts rows left unsent, and a sign-out offline keeps them on the device', async () => {
    const gateway = await openGateway()
    const browser = await openBrowser()
    const tab = await openTab(gateway, browser, { offline: true })

    await vi.waitFor(() => expect(tab.space.sync).toBeDefined(), WAIT)
    await annCreates(tab.space, 'offline')

    expect((await tab.space.unsent())._unsafeUnwrap()).toBe(true)
    expect(await tab.space.signOut({ online: false })).toBe('offline')
    expect(await outboxOf(browser)).toBe(1)
  })

  it('reports a command of rows the gateway refused as a refused push, which the session publishes', async () => {
    const gateway = await openGateway()
    const browser = await openBrowser()
    const tab = await openTab(gateway, browser)

    await vi.waitFor(() => expect(tab.space.sync).toBeDefined(), WAIT)
    // An id bound to someone else: the gateway refuses the create.
    await annCreates(tab.space, 'not mine', identityIdFactory.create())

    const refused = await vi.waitFor(
      () =>
        tab.errors.find(({ code }) => code === 'data:PUSH_REJECTED') ??
        expect.unreachable('a refused push'),
      WAIT,
    )

    expect(refused.cause).toMatchObject({ region: 'tenant:acme', reason: 'forbidden' })
    expect(await outboxOf(browser)).toBe(0)
  })

  it('catches a device up past two offline edits of a note that together pass its length: the gateway refuses the later, and both devices hold the text it took', async () => {
    const gateway = await openGateway()
    const one = await openBrowser()
    const other = await openBrowser()
    const first = await openTab(gateway, one, { device: 'one' })
    const second = await openTab(gateway, other, { device: 'other' })

    await vi.waitFor(() => expect(first.space.sync).toBeDefined(), WAIT)
    await vi.waitFor(() => expect(second.space.sync).toBeDefined(), WAIT)

    const middle = 'm'.repeat(300)
    const { id, seed } = await boundIds.note.allocate(ann.id)
    const ran = async (written: ReturnType<IdentitySpace['writePath']['run']>) =>
      expect((await written).isOk()).toBe(true)

    await ran(
      first.space.writePath.run(
        organisationCommands.createNote,
        { id, author: ann.id, text: middle },
        { actorId: ann.id, seed },
      ),
    )
    await first.space.settled(WAIT.timeout)
    await vi.waitFor(
      async () => expect(await noteText(await other.tenant('acme'), id)).toBe(middle),
      WAIT,
    )

    // Offline, each device edits the note within its 500 characters; merged, the edits pass them.
    first.transport().goOffline()
    second.transport().goOffline()

    const prepended = `${'a'.repeat(150)}${middle}`

    await ran(
      first.space.writePath.run(
        organisationCommands.updateNote,
        { id, text: prepended },
        { actorId: ann.id },
      ),
    )
    await ran(
      second.space.writePath.run(
        organisationCommands.updateNote,
        { id, text: `${middle}${'b'.repeat(150)}` },
        { actorId: ann.id },
      ),
    )

    first.transport().goOnline()
    await first.space.settled(WAIT.timeout)

    expect(await noteText(gateway.server, id)).toBe(prepended)

    // The other device catches up, sends its edit, and the gateway refuses the text it would make.
    second.transport().goOnline()
    await second.space.settled(WAIT.timeout)

    const refused =
      second.errors.find(({ code }) => code === 'data:PUSH_REJECTED') ??
      expect.unreachable('a refused push')

    expect(refused.cause).toMatchObject({ region: 'tenant:acme', reason: 'invalid' })
    expect(await outboxOf(other)).toBe(0)
    expect(await noteText(await other.tenant('acme'), id)).toBe(prepended)
    expect(await noteText(await one.tenant('acme'), id)).toBe(prepended)
    expect(await noteText(gateway.server, id)).toBe(prepended)
  }, 30_000)
})
