import { CONTRACT_ROLES } from '@workspace/kernel'
import type { Mailbox } from '@workspace/mailbox'
import { RegionDoc } from '@workspace/replica'
import { type Membership, membership } from '@workspace/replica/protocol'
import { tabPeers } from '@workspace/replica/rows'
import { z } from '@workspace/zod'

import type { SmokeDevice } from '../device'
import { freshPassword } from '../fresh-password'
import { callAs, postCredentials, type SignedIn, signUp } from '../http'
import { reported } from '../reported-answer'
import { check, hello, type Opened, step, takeUpdates } from '../steps'

import type { Member } from './member'
import { acked, sendDelete, sendEdit, sendNote, takeAnswer, takeRows } from './notes'
import { refusedWriteSteps } from './refused-writes'
import { removalSteps } from './removal'

const createdOrganisation = z.object({ membership: membership })

/** What an invite answers, as far as the smoke reads it: the invitation's id. */
const invitedEmail = z.object({ invitation: z.object({ id: z.string() }) })

/** What the signed-in account's invitations answer, as far as the smoke reads them: their ids. */
const listedInvitations = z.object({ invitations: z.array(z.object({ id: z.string() })) })

const listedMemberships = z.object({ memberships: z.array(membership) })

/** Whether a welcome's regions name `region`. */
function hasRegion(regions: readonly { readonly region: string }[], region: string): boolean {
  return regions.some((entry) => entry.region === region)
}

/** The membership of `key` among a welcome's memberships; the step fails without it. */
function membershipOf(memberships: readonly Membership[], key: string): Membership {
  const found = memberships.find((entry) => entry.tenant.key === key)

  if (found === undefined) throw new Error(`no membership of ${key}`)

  return found
}

/**
 * `signedIn`'s member with its `device` subscribed to `region` and to its rows under
 * `membership`, from nothing: the answers are the steps' to take.
 */
function subscribedMember(
  signedIn: SignedIn,
  device: SmokeDevice,
  region: string,
  membership: Membership,
): Member {
  device.subscribe(region)

  return {
    signedIn,
    device,
    doc: RegionDoc.inMemory('tenant', region),
    rows: device.rowSubscribe(region, membership.generation),
    peers: tabPeers(),
    held: new Map(),
  }
}

/** A welcome's memberships as `<key>:<role>`, the way the steps compare them. */
function rolesOf(memberships: readonly Membership[]): string {
  return memberships.map((entry) => `${entry.tenant.key}:${entry.role}`).join()
}

/**
 * The organisation path: `owner` creates an organisation and invites a second identity into
 * it by email; the second identity accepts the invitation by the id the invite answered, never
 * by finding it by the organisation's name, and its device then writes into the organisation's
 * region, is refused a note in another member's name, and is removed. The organisation and the
 * second identity stay on the stand, for the sweep of `@example.test` accounts.
 */
export async function organisationSteps(
  base: string,
  mailbox: Mailbox,
  opened: Opened,
  owner: SignedIn,
  ownerCredentials: { readonly email: string; readonly password: string },
): Promise<void> {
  const key = `smoke_${Date.now().toString(36)}`
  const region = `tenant:${key}`

  await step(`organisation ${key} created: 201 with the owner as admin`, async () => {
    const answer = await callAs(base, 'POST', '/organisations', owner, { key, name: 'Smoke' })

    check(answer.status === 201, `answered ${reported(answer)}`)

    const { membership: created } = createdOrganisation.parse(answer.body)

    check(
      created.tenant.key === key && created.role === CONTRACT_ROLES.admin,
      'not the admin of the key',
    )
  })

  const guest: SignedIn = await step('signed up a second identity: no memberships', async () => {
    const signedUp = await signUp(base, mailbox, {
      email: `smoke-${crypto.randomUUID()}@example.test`,
      password: freshPassword(),
      device: { id: 'smoke-guest-device', label: 'Smoke guest' },
    })
    const answer = await callAs(base, 'GET', '/organisations', signedUp)

    check(answer.status === 200, `answered ${reported(answer)}`)
    check(
      listedMemberships.parse(answer.body).memberships.length === 0,
      'the new identity belongs to an organisation',
    )

    return signedUp
  })

  const invitation = await step(
    'the second identity invited by email: 201 with its id',
    async () => {
      const answer = await callAs(base, 'POST', `/organisations/${key}/invitations`, owner, {
        email: guest.identity.email,
        role: CONTRACT_ROLES.member,
      })

      check(answer.status === 201, `answered ${reported(answer)}`)

      return invitedEmail.parse(answer.body).invitation.id
    },
  )

  await step('the second identity accepted the invitation by its id: 200, a member', async () => {
    const listed = await callAs(base, 'GET', '/invitations', guest)

    check(listed.status === 200, `answered ${reported(listed)}`)
    check(
      listedInvitations.parse(listed.body).invitations.some((each) => each.id === invitation),
      'the invitation is not listed for the second identity',
    )

    const accepted = await callAs(base, 'POST', '/invitations/accept', guest, { invitation })

    check(accepted.status === 200, `answered ${reported(accepted)}`)

    const { membership: joined } = createdOrganisation.parse(accepted.body)

    check(
      joined.tenant.key === key && joined.role === CONTRACT_ROLES.member,
      'not a member of the key',
    )
  })

  const guestDevice = await step(
    'invited device welcomed with the organisation region',
    async () => {
      const { device, welcome } = await hello(base, opened, guest)

      check(
        rolesOf(welcome.memberships) === `${key}:member`,
        `welcomed with ${JSON.stringify(welcome.memberships)}`,
      )
      check(
        hasRegion(welcome.regions, region),
        `no ${region} in ${JSON.stringify(welcome.regions)}`,
      )

      return { device, membership: membershipOf(welcome.memberships, key) }
    },
  )

  const guestMember = await step(
    "invited device subscribed to the organisation's region and rows: an empty snapshot, no rows",
    async () => {
      const member = subscribedMember(guest, guestDevice.device, region, guestDevice.membership)

      check(
        (await takeUpdates(member.device, member.doc, true)) === 0,
        'the snapshot is not at head 0',
      )
      await takeAnswer(member)
      check(member.held.size === 0, `the invited device holds ${member.held.size} rows`)

      return member
    },
  )

  const ownerMember = await step(
    "owner device subscribed to the organisation's region and rows",
    async () => {
      const { device, welcome } = await hello(base, opened, owner)

      check(
        rolesOf(welcome.memberships) === `${key}:admin`,
        `welcomed with ${JSON.stringify(welcome.memberships)}`,
      )
      check(
        hasRegion(welcome.regions, region),
        `no ${region} in ${JSON.stringify(welcome.regions)}`,
      )

      const member = subscribedMember(owner, device, region, membershipOf(welcome.memberships, key))

      check(
        (await takeUpdates(member.device, member.doc, true)) === 0,
        'the snapshot is not at head 0',
      )
      await takeAnswer(member)

      return member
    },
  )

  const noteId = await step(
    'invited device wrote a note: acknowledged, the owner device received it',
    async () => {
      const { id, cid } = await sendNote(guestMember, 'Hello team')

      await acked(guestMember, cid)
      await takeRows(ownerMember)
      check(ownerMember.held.get(id)?.values['text'] === 'Hello team', 'no note for the owner')

      return id
    },
  )

  await step(
    "owner (admin) edited the invited device's note: acknowledged, the invited device received it",
    async () => {
      await acked(ownerMember, sendEdit(ownerMember, noteId, 'Hello team, edited by the admin'))
      await takeRows(guestMember)
      check(
        guestMember.held.get(noteId)?.values['text'] === 'Hello team, edited by the admin',
        'the edit did not reach the invited device',
      )
    },
  )

  const ownerNoteId = await step(
    'owner wrote a note of its own: acknowledged, the invited device received it',
    async () => {
      const { id, cid } = await sendNote(ownerMember, 'From the admin')

      await acked(ownerMember, cid)
      await takeRows(guestMember)
      check(guestMember.held.has(id), "the owner's note did not reach the invited device")

      return id
    },
  )

  await step(
    'invited device deleted its own note: acknowledged, gone from the owner device',
    async () => {
      await acked(guestMember, sendDelete(guestMember, noteId), 'deleted')
      await takeRows(ownerMember)
      check(!ownerMember.held.has(noteId), 'the owner device still holds the deleted note')
    },
  )

  await step(
    "a late device of the owner subscribed to the rows: it holds the admin's note only",
    async () => {
      const late = await postCredentials(base, '/auth/sign-in/email', {
        ...ownerCredentials,
        device: { id: 'smoke-device-late', label: 'Smoke late device' },
      })
      const { device, welcome } = await hello(base, opened, late)
      const lateMember = subscribedMember(
        late,
        device,
        region,
        membershipOf(welcome.memberships, key),
      )

      await takeAnswer(lateMember)
      check(
        lateMember.held.get(ownerNoteId)?.values['text'] === 'From the admin',
        "the answer misses the admin's note",
      )
      check(!lateMember.held.has(noteId), 'the answer holds a deleted note')
    },
  )

  await refusedWriteSteps({ owner: ownerMember, guest: guestMember, ownerNoteId })

  await removalSteps(base, opened, { key, region, owner, guest: guestMember })
}
