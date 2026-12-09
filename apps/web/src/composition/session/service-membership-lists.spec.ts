/**
 * The order of the membership lists a device hears, by their revision, and the generation of
 * each membership: a list older than the last one applied is ignored, whatever path it came by,
 * and an organisation database kept under another generation goes before it opens.
 */

import { okAsync } from 'neverthrow'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { identityIdFactory, tenantIdFactory } from '@workspace/ids'
import { CONTRACT_ROLES } from '@workspace/kernel'
import type { Membership, MembershipGeneration, MembershipList } from '@workspace/replica/protocol'

import { fakeGatewayAuth } from '../__fixtures__/gateway-auth'
import {
  browserDatabases,
  openTestWorld,
  signUpVerified,
  type TestWorld,
  type TestWorldOptions,
} from '../__fixtures__/session'
import { signedIn as signedInOn } from '../__fixtures__/signed-in'
import {
  type KeptDevice,
  membershipsKeyOf,
  memoryStorage,
  savedMembershipList,
  savedTenantDatabases,
  saveTenantDatabases,
} from '../storage'

const ann: KeptDevice = {
  identity: { id: identityIdFactory.create(), email: 'ann@example.test' },
  token: 'token-ann',
  memberships: [],
  revision: 0,
}

const generation = (id: string): MembershipGeneration => ({ at: '2026-12-09T10:00:00Z', id })

const acmeTenant = { id: tenantIdFactory.create(), key: 'acme', name: 'Acme' }

const acme: Membership = {
  tenant: acmeTenant,
  role: CONTRACT_ROLES.member,
  generation: generation('mbr_acme_1'),
}

/** Acme again, after Ann left it and was admitted anew: another membership. */
const acmeAgain: Membership = { ...acme, generation: generation('mbr_acme_2') }

const globex: Membership = {
  tenant: { id: tenantIdFactory.create(), key: 'globex', name: 'Globex' },
  role: CONTRACT_ROLES.member,
  generation: generation('mbr_globex_1'),
}

const worlds: TestWorld[] = []

afterEach(async () => {
  const closing = worlds.splice(0)

  await Promise.all(closing.map((world) => world.close()))

  for (const world of closing) {
    expect(world.failures).toEqual([])
  }
})

async function world(options: TestWorldOptions = {}): Promise<TestWorld> {
  const opened = await openTestWorld(options)

  worlds.push(opened)

  return opened
}

/** A tab of a browser that keeps `device` signed in, offline, its space open and leading. */
async function signedIn(device: KeptDevice = ann, options: TestWorldOptions = {}) {
  const storage = options.storage ?? memoryStorage()
  const saved = signedInOn(storage, device)
  const tab = await world({ online: false, ...options, storage })

  expect((await tab.session.restore()).isOk()).toBe(true)
  await vi.waitFor(() => expect(tab.states.at(-1)).toEqual({ leader: true, channel: 'down' }))

  const channel = tab.contexts()[0] ?? expect.unreachable("the channel of Ann's space")

  return { ...tab, storage, saved, channel }
}

const keys = (memberships: readonly Membership[]) => memberships.map(({ tenant }) => tenant.key)

type SignedIn = Awaited<ReturnType<typeof signedIn>>

/**
 * Has `stale` arrive, then the newer list `next` over the channel after it, and answers the keys
 * of every list the session showed meanwhile: lists are applied in the order they came, so once
 * `next` shows, the stale one had its turn and was applied or ignored.
 */
async function shownUntil(
  { session, channel }: SignedIn,
  stale: () => void,
  next: MembershipList,
): Promise<string[][]> {
  const shown: string[][] = []
  const stop = session.subscribeMemberships(() => shown.push(keys(session.memberships())))

  stale()
  channel.onMemberships(next)
  await vi.waitFor(() => expect(keys(session.memberships())).toEqual(keys(next.memberships)))
  stop()

  return shown
}

describe('the revision of the membership lists a device applies', () => {
  it('ignores a list over the channel whose revision is not greater than the last applied', async () => {
    const tab = await signedIn()
    const { session, channel } = tab

    channel.onMemberships({ memberships: [acme, globex], revision: 3 })
    await vi.waitFor(() => expect(keys(session.memberships())).toEqual(['acme', 'globex']))

    const shown = await shownUntil(
      tab,
      () => {
        channel.onMemberships({ memberships: [acme], revision: 2 })
        channel.onMemberships({ memberships: [], revision: 3 })
      },
      { memberships: [globex], revision: 4 },
    )

    expect(shown).not.toContainEqual(['acme'])
    expect(shown).not.toContainEqual([])
  })

  it('keeps the revision of a list that names no organisation, and ignores an older one after it', async () => {
    const tab = await signedIn({ ...ann, memberships: [acme] })
    const { session, storage, saved, channel } = tab

    channel.onMemberships({ memberships: [], revision: 4 })
    await vi.waitFor(() => expect(session.memberships()).toEqual([]))
    expect(savedMembershipList(storage, saved)).toEqual({ memberships: [], revision: 4 })

    const shown = await shownUntil(
      tab,
      () => channel.onMemberships({ memberships: [acme], revision: 3 }),
      { memberships: [globex], revision: 5 },
    )

    expect(shown).not.toContainEqual(['acme'])
  })

  it('ignores a join answer older than a list heard over the channel', async () => {
    const { session, channel } = await signedIn()
    const adopt = session.membershipAdopter()

    // The gateway's list after a removal that followed the join comes first.
    channel.onMemberships({ memberships: [globex], revision: 5 })
    await vi.waitFor(() => expect(keys(session.memberships())).toEqual(['globex']))

    await adopt({ memberships: [acme, globex], revision: 4 })

    expect(keys(session.memberships())).toEqual(['globex'])
  })

  it('ignores a list over the channel older than a join answer applied', async () => {
    const tab = await signedIn()
    const { session, channel } = tab
    const adopt = session.membershipAdopter()

    await adopt({ memberships: [acme], revision: 4 })
    expect(keys(session.memberships())).toEqual(['acme'])

    // The list of an earlier change of memberships, still on its way when the join answered.
    const shown = await shownUntil(
      tab,
      () => channel.onMemberships({ memberships: [], revision: 3 }),
      { memberships: [acme, globex], revision: 5 },
    )

    expect(shown).not.toContainEqual([])
  })

  it('ignores a list over the channel older than the one another tab saved', async () => {
    const tab = await signedIn()
    const { session, storage, saved, channel } = tab

    // Another tab, which led before, saved the list of revision 7.
    storage.changeElsewhere(
      membershipsKeyOf(saved.signIn),
      JSON.stringify({ identity: ann.identity.id, memberships: [acme], revision: 7 }),
    )
    await vi.waitFor(() => expect(keys(session.memberships())).toEqual(['acme']))

    const shown = await shownUntil(
      tab,
      () => channel.onMemberships({ memberships: [acme, globex], revision: 6 }),
      { memberships: [globex], revision: 8 },
    )

    expect(shown).not.toContainEqual(['acme', 'globex'])
    expect(savedMembershipList(storage, saved)?.revision).toBe(8)
  })

  it('ignores a welcome whose list is not newer than the one the sign-in read', async () => {
    const auth = fakeGatewayAuth()
    const tab = await world({
      auth,
      memberships: [],
      listMemberships: () => okAsync({ memberships: [acme], revision: 5 }),
    })
    const cat = { email: 'cat@example.test', password: 'Secret-cat1', name: 'Cat', locale: 'en' }

    expect((await signUpVerified(tab.session, auth, cat)).isOk()).toBe(true)
    await vi.waitFor(() => expect(tab.states.at(-1)).toEqual({ leader: true, channel: 'up' }))

    // The stub welcomes every device with no organisation, at revision 0.
    expect(keys(tab.session.memberships())).toEqual(['acme'])
  })
})

describe('the generation of a membership', () => {
  it('deletes a database kept under another generation before the space opens it', async () => {
    const storage = memoryStorage()
    const shared = browserDatabases({ tenants: true })
    const order: string[] = []

    // A sign-in before this one kept Acme's database of the membership that ended since.
    saveTenantDatabases(storage, ann.identity.id, [{ key: 'acme', generation: acme.generation }])

    const tab = await signedIn(
      { ...ann, memberships: [acmeAgain], revision: 2 },
      {
        storage,
        onTenantDeleted: (key) => order.push(`delete ${key}`),
        databases: {
          open: (identity) => shared.open(identity),
          openTenant: (identity, key) => {
            order.push(`open ${key}`)

            return shared.openTenant?.(identity, key) ?? expect.unreachable('shared databases')
          },
        },
      },
    )

    expect(order).toEqual(['delete acme', 'open acme'])
    expect(keys(tab.session.memberships())).toEqual(['acme'])
    expect(savedTenantDatabases(storage, ann.identity.id)).toEqual([
      { key: 'acme', generation: acmeAgain.generation },
    ])
  })

  it('fences the space of a membership that a newer generation replaced before the new one opens', async () => {
    const { session, channel, tenantsOpened, tenantsDestroyed } = await signedIn({
      ...ann,
      memberships: [acme],
    })

    expect(tenantsOpened()).toEqual(['acme'])

    channel.onMemberships({ memberships: [acmeAgain], revision: 1 })

    await vi.waitFor(() => expect(tenantsOpened()).toEqual(['acme', 'acme']))
    expect(tenantsDestroyed()).toEqual(['acme'])
    expect(session.memberships()).toEqual([acmeAgain])
    expect(session.space()?.memberships()).toEqual([acmeAgain])
  })

  it('removes the database of an organisation the identity left while offline, once the welcome says so', async () => {
    const tab = await world({ online: false, memberships: [acme] })
    const storage = tab.storage
    const saved = signedInOn(storage, { ...ann, memberships: [acme] })

    expect((await tab.session.restore()).isOk()).toBe(true)
    await vi.waitFor(() => expect(tab.tenantsOpened()).toEqual(['acme']))

    // Ann was removed from Acme while this device was offline; it comes back.
    tab.stub.setMemberships(ann.identity.id, { memberships: [], revision: 1 })
    tab.transports()[0]?.goOnline()

    await vi.waitFor(() => expect(tab.tenantsDestroyed()).toEqual(['acme']))
    expect(tab.session.memberships()).toEqual([])
    expect(tab.session.space()?.tenants()).toEqual([])
    expect(savedMembershipList(storage, saved)).toEqual({ memberships: [], revision: 1 })
  })
})
