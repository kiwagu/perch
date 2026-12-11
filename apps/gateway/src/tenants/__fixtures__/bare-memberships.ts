import type { Result } from 'neverthrow'
import { expect } from 'vitest'

import type { Membership, MembershipGeneration, MembershipList } from '@workspace/replica/protocol'

/**
 * A membership as the specs compare it: its organisation and its role, without the generation
 * the directory mints for it (its own spec, `membership-revision.spec.ts`, checks that one).
 */
export type BareMembership = Pick<Membership, 'tenant' | 'role'>

/** `membership` without its generation. */
export function bare(membership: Membership): BareMembership {
  return { tenant: membership.tenant, role: membership.role }
}

/** The memberships of `list` without their generations, and without the list's revision. */
export function bareOf(list: MembershipList): BareMembership[] {
  return list.memberships.map(bare)
}

/** A read of an identity's memberships, as `bareOf` gives them. */
export function bareList<E>(read: Result<MembershipList, E>): Result<BareMembership[], E> {
  return read.map(bareOf)
}

/** Matches any revision, for a spec that compares a list whose revision it does not count. */
export const anyRevision = expect.any(Number) as number

/** Matches any generation, for a spec that compares a membership whose generation it does not hold. */
export const anyGeneration = expect.anything() as MembershipGeneration
