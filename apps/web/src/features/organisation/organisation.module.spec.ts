import { errAsync } from 'neverthrow'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { dataError, type LocalDb, SHAPE_RUNNER } from '@workspace/data'
import { openTestDb, readSchema } from '@workspace/data/testing'
import { Container } from '@workspace/di'
import { boundIds, tenantIdFactory } from '@workspace/ids'
import { CONTRACT_ROLES, CONTRACT_ROUTES } from '@workspace/kernel'
import type { Membership } from '@workspace/replica/protocol'

import { type FakeGatewayAuth, fakeGatewayAuth } from '../../composition/__fixtures__/gateway-auth'
import noteTextStatement from '../../composition/__fixtures__/note-text-by-id.surql'
import rowOutboxCountStatement from '../../composition/__fixtures__/row-outbox-count.surql'
import {
  type BrowserDatabases,
  openTestWorld,
  signUpVerified,
  type TestWorld,
} from '../../composition/__fixtures__/session'
import { COMMANDS } from '../../platform/commands.port'
import { INVITATIONS, type InvitationsPort } from '../../platform/invitations.port'
import { ORGANISATIONS, type OrganisationsPort } from '../../platform/organisations.port'
import { SESSION } from '../../platform/session.port'
import { TENANT_COMMANDS } from '../../platform/tenant-commands.port'

import { NOTES_SERVICE } from './application/notes.service'
import { ORGANISATION_SERVICE } from './application/organisation.service'
import { OrganisationModule } from './organisation.module'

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

const offline = () => errAsync(dataError('data:OFFLINE', 'the gateway is out of reach'))

/** The gateway's organisation routes out of reach: these tests go through the session alone. */
const unreachable: OrganisationsPort = {
  create: offline,
  members: offline,
  invite: offline,
  invitations: offline,
  revokeInvitation: offline,
  setRole: offline,
  remove: offline,
}

const noInvitations: InvitationsPort = {
  read: offline,
  mine: offline,
  accept: offline,
  decline: offline,
}

let world: TestWorld
let auth: FakeGatewayAuth
let container: Container
/** The databases of the browser's organisations, by key, as the session opened them. */
let tenants: Map<string, LocalDb>

/** The browser's databases: each organisation's kept by its key for the spec to read. */
function keptDatabases(): BrowserDatabases {
  return {
    open: () => openTestDb(),
    openTenant: (_identity, key) =>
      openTestDb({ schema: readSchema('tenant'), database: 'tenant' }).map((local) => {
        tenants.set(key, local)

        return local
      }),
  }
}

/** The world of the module's specs, its accounts members of `memberships`. */
async function openModule(memberships: readonly Membership[]): Promise<void> {
  auth = fakeGatewayAuth()
  tenants = new Map()
  world = await openTestWorld({ memberships, auth, databases: keptDatabases() })

  const root = new Container()
    .singleton(SHAPE_RUNNER, () => world.session.runner)
    .singleton(COMMANDS, () => world.commands)
    .singleton(TENANT_COMMANDS, () => world.tenantCommands)
    .singleton(SESSION, () => world.session)
    .singleton(ORGANISATIONS, () => unreachable)
    .singleton(INVITATIONS, () => noInvitations)

  container = root.child()

  for (const provider of OrganisationModule.providers) {
    container.singleton(provider.provide, provider.useFactory)
  }
}

beforeEach(async () => {
  await openModule([acme])
})

afterEach(async () => {
  await world.close()

  expect(world.failures).toEqual([])
})

describe('OrganisationModule', () => {
  it("writes and reads the current organisation's notes over the application ports", async () => {
    const ann = (
      await signUpVerified(world.session, auth, {
        email: 'ann@example.test',
        password: 'Secret-ann1',
        name: 'Ann',
        locale: 'en',
      })
    )._unsafeUnwrap()

    expect(container.get(ORGANISATION_SERVICE).current()).toEqual(acme)
    expect(
      (
        await container.get(NOTES_SERVICE).add({ author: ann.id, text: ' Hello ', key: 'acme' })
      ).isOk(),
    ).toBe(true)
    expect((await world.session.flush()).isOk()).toBe(true)

    const [note, ...others] = (await container.get(NOTES_SERVICE).read())._unsafeUnwrap()

    expect(others).toEqual([])
    expect(note?.text).toBe('Hello')
    expect(note?.author).toBe(ann.id)
    expect(world.tenantsOpened()).toEqual(['acme'])
  })

  it('writes a note added in one organisation there, though another became current while its id was allocated', async () => {
    await world.close()
    await openModule([acme, globex])

    const ann = (
      await signUpVerified(world.session, auth, {
        email: 'ann@example.test',
        password: 'Secret-ann1',
        name: 'Ann',
        locale: 'en',
      })
    )._unsafeUnwrap()
    const organisation = container.get(ORGANISATION_SERVICE)

    expect(organisation.current()).toEqual(acme)

    const minted = await boundIds.note.allocate(ann.id)
    let allocated = (): void => {}
    const allocating = new Promise<typeof minted>((resolve) => {
      allocated = () => resolve(minted)
    })

    vi.spyOn(boundIds.note, 'allocate').mockReturnValueOnce(allocating)

    const added = container
      .get(NOTES_SERVICE)
      .add({ author: ann.id, text: 'For Acme', key: 'acme' })

    world.session.selectTenant('globex')
    await vi.waitFor(() => expect(organisation.current()).toEqual(globex))
    allocated()

    expect((await added).isOk()).toBe(true)

    const textIn = async (key: string) =>
      (
        await tenants.get(key)?.db.query<[string | undefined]>(noteTextStatement, { id: minted.id })
      )?.[0] ?? undefined
    const outboxIn = async (key: string) =>
      (
        await tenants
          .get(key)
          ?.db.query<[Array<{ readonly count: number }>]>(rowOutboxCountStatement)
      )?.[0][0]?.count ?? 0

    expect(await textIn('acme')).toBe('For Acme')
    expect(await outboxIn('acme')).toBe(1)
    expect(await textIn('globex')).toBeUndefined()
    expect(await outboxIn('globex')).toBe(0)
  })

  it('refuses a note added under a membership that was replaced while its id was allocated: nothing is written', async () => {
    const ann = (
      await signUpVerified(world.session, auth, {
        email: 'ann@example.test',
        password: 'Secret-ann1',
        name: 'Ann',
        locale: 'en',
      })
    )._unsafeUnwrap()
    const organisation = container.get(ORGANISATION_SERVICE)

    expect(organisation.current()).toEqual(acme)

    const minted = await boundIds.note.allocate(ann.id)
    let allocated = (): void => {}
    const allocating = new Promise<typeof minted>((resolve) => {
      allocated = () => resolve(minted)
    })

    vi.spyOn(boundIds.note, 'allocate').mockReturnValueOnce(allocating)

    const added = container
      .get(NOTES_SERVICE)
      .add({ author: ann.id, text: 'Under the old membership', key: 'acme' })
    // Removed from acme and admitted again: the same key, a membership of another generation.
    const again: Membership = {
      ...acme,
      generation: { at: '2026-12-09T11:00:00Z', id: 'mbr_acme_again' },
    }

    world.stub.setMemberships(ann.id, { memberships: [again], revision: 1 })
    await vi.waitFor(() => expect(organisation.current()).toEqual(again))
    allocated()

    expect((await added).isErr()).toBe(true)

    const local = tenants.get('acme') ?? expect.unreachable("acme's database")
    const [[text], [counts]] = await Promise.all([
      local.db.query<[string | undefined]>(noteTextStatement, { id: minted.id }),
      local.db.query<[Array<{ readonly count: number }>]>(rowOutboxCountStatement),
    ])

    expect(text ?? undefined).toBeUndefined()
    expect(counts[0]?.count ?? 0).toBe(0)
  })

  it('routes signed-in users to the organisation page, and anyone to the invitation page', () => {
    expect(
      OrganisationModule.routes.map(({ path, page, guard, roles }) => ({
        path,
        page,
        guard,
        roles,
      })),
    ).toEqual([
      {
        path: CONTRACT_ROUTES.organisation,
        page: 'OrganisationPage',
        guard: 'authenticated',
        roles: [CONTRACT_ROLES.identity, CONTRACT_ROLES.member, CONTRACT_ROLES.admin],
      },
      {
        path: CONTRACT_ROUTES['organisation.invitation'],
        page: 'InvitationPage',
        guard: undefined,
        roles: [CONTRACT_ROLES.guest, CONTRACT_ROLES.identity],
      },
    ])
    expect(Object.keys(OrganisationModule.declarations)).toEqual([
      'OrganisationPage',
      'InvitationPage',
    ])
  })
})
