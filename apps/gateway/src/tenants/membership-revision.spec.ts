import { afterEach, describe, expect, it } from 'vitest'

import { type LocalDb, recordId } from '@workspace/data'
import { openTestDb, readSchema } from '@workspace/data/testing'
import type { IdentityId } from '@workspace/ids'
import { CONTRACT_ROLES } from '@workspace/kernel'

import { DIRECTORY, NAMESPACE } from '../config'

import membershipGeneration from './__fixtures__/membership-generation.surql'
import membershipRevisionRows from './__fixtures__/membership-revision-rows.surql'
import organisationMemberships from './__fixtures__/organisation-memberships.surql'
import { OrganisationLookup } from './organisation-lookup'
import invitationAcceptStatement from './surql/invitation-accept.surql'
import membershipAddStatement from './surql/membership-add.surql'
import membershipRemoveStatement from './surql/membership-remove.surql'
import membershipSetRoleStatement from './surql/membership-set-role.surql'
import tenantReadyStatement from './surql/tenant-ready.surql'
import tenantRemoveStatement from './surql/tenant-remove.surql'

let directory: LocalDb | undefined

afterEach(async () => {
  await directory?.close()
  directory = undefined
})

/**
 * A directory holding acme, beta and gamma with their members (ann, bob, cat), and dan with an
 * invitation into beta and delta, its organisation still provisioning.
 */
async function opened(): Promise<LocalDb> {
  const local = (
    await openTestDb({ namespace: NAMESPACE, database: DIRECTORY, schema: readSchema('directory') })
  )._unsafeUnwrap()

  await local.db.query(organisationMemberships)
  await local.db.query(membershipRevisionRows)
  directory = local

  return local
}

/** The revision of `identity`'s memberships, as the directory holds it now. */
async function revisionOf(local: LocalDb, identity: string): Promise<number> {
  const list = await new OrganisationLookup(local).membershipsOf(identity as IdentityId)

  return list._unsafeUnwrap().revision
}

describe('the revision of an identity’s memberships', () => {
  it('is 0 for an identity whose memberships never changed through a statement', async () => {
    const local = await opened()

    expect(await revisionOf(local, 'dan')).toBe(0)
  })

  it('advances when the identity joins (membership-add)', async () => {
    const local = await opened()

    await local.db.query(membershipAddStatement, {
      id: 'mbr_dan_in_acme',
      identity: recordId('identity', 'dan'),
      tenant: recordId('tenant', 'acme'),
      role: CONTRACT_ROLES.member,
    })

    expect(await revisionOf(local, 'dan')).toBe(1)
    expect(await revisionOf(local, 'ann')).toBe(0)
  })

  it('advances when the identity accepts an invitation (invitation-accept)', async () => {
    const local = await opened()

    await local.db.query(invitationAcceptStatement, {
      id: 'mbr_dan_in_beta',
      identity: recordId('identity', 'dan'),
      tenant: recordId('tenant', 'beta'),
      role: CONTRACT_ROLES.member,
      invitation: 'inv',
    })

    expect(await revisionOf(local, 'dan')).toBe(1)
  })

  it('advances nothing when the transaction that would join fails', async () => {
    const local = await opened()

    await expect(
      local.db.query(membershipAddStatement, {
        id: 'mbr_cat_again',
        identity: recordId('identity', 'cat'),
        tenant: recordId('tenant', 'acme'),
        role: CONTRACT_ROLES.member,
      }),
    ).rejects.toThrow()
    expect(await revisionOf(local, 'cat')).toBe(0)
  })

  it('advances when the identity’s role changes (membership-set-role)', async () => {
    const local = await opened()

    await local.db.query(membershipSetRoleStatement, {
      identity: recordId('identity', 'cat'),
      tenant: recordId('tenant', 'acme'),
      role: CONTRACT_ROLES.admin,
    })

    expect(await revisionOf(local, 'cat')).toBe(1)
    expect(await revisionOf(local, 'bob')).toBe(0)
  })

  it('advances when the identity leaves (membership-remove)', async () => {
    const local = await opened()

    await local.db.query(membershipRemoveStatement, {
      identity: recordId('identity', 'cat'),
      tenant: recordId('tenant', 'beta'),
    })

    expect(await revisionOf(local, 'cat')).toBe(1)
  })

  it('advances for every member of an organisation that goes whole (tenant-remove)', async () => {
    const local = await opened()

    await local.db.query(tenantRemoveStatement, {
      tenant: recordId('tenant', 'acme'),
      database: 't_acme',
    })

    expect(await revisionOf(local, 'ann')).toBe(1)
    expect(await revisionOf(local, 'bob')).toBe(1)
    expect(await revisionOf(local, 'cat')).toBe(1)
    expect(await revisionOf(local, 'dan')).toBe(0)
  })

  it('advances for the creator when its organisation becomes ready (tenant-ready)', async () => {
    const local = await opened()

    await local.db.query(tenantReadyStatement, { id: 'delta' })

    expect(await revisionOf(local, 'dan')).toBe(1)
  })
})

describe('OrganisationLookup.membershipsOf', () => {
  it('answers the whole list with its revision, each membership with its generation', async () => {
    const local = await opened()
    const [rows] = await local.db.query<[{ id: unknown; at: string }[]]>(membershipGeneration, {
      identity: recordId('identity', 'cat'),
      tenant: recordId('tenant', 'beta'),
    })
    const beta = rows[0] ?? expect.unreachable('cat’s membership of beta')

    await local.db.query(membershipSetRoleStatement, {
      identity: recordId('identity', 'cat'),
      tenant: recordId('tenant', 'acme'),
      role: CONTRACT_ROLES.admin,
    })

    const list = (
      await new OrganisationLookup(local).membershipsOf('cat' as IdentityId)
    )._unsafeUnwrap()

    expect(list.revision).toBe(1)
    expect(list.memberships.map(({ tenant, role }) => [tenant.key, role])).toEqual([
      ['acme', CONTRACT_ROLES.admin],
      ['beta', CONTRACT_ROLES.member],
      ['gamma', CONTRACT_ROLES.admin],
    ])
    expect(list.memberships[1]?.generation).toEqual({ at: beta.at, id: String(beta.id) })
  })

  it('gives a membership that ended and began again another generation', async () => {
    const local = await opened()
    const lookup = new OrganisationLookup(local)
    const before = (await lookup.membershipsOf('cat' as IdentityId))._unsafeUnwrap()

    await local.db.query(membershipRemoveStatement, {
      identity: recordId('identity', 'cat'),
      tenant: recordId('tenant', 'beta'),
    })
    await local.db.query(membershipAddStatement, {
      id: 'mbr_cat_in_beta_again',
      identity: recordId('identity', 'cat'),
      tenant: recordId('tenant', 'beta'),
      role: CONTRACT_ROLES.member,
    })

    const after = (await lookup.membershipsOf('cat' as IdentityId))._unsafeUnwrap()
    const betaOf = (list: typeof after) =>
      list.memberships.find(({ tenant }) => tenant.key === 'beta')

    expect(after.revision).toBe(2)
    expect(betaOf(after)?.generation.id).toBe('mbr_cat_in_beta_again')
    expect(betaOf(after)?.generation).not.toEqual(betaOf(before)?.generation)
  })
})
