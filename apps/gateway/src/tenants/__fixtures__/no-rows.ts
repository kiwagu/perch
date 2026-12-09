/**
 * The row hub's steps for the specs of the organisations that carry no rows: a change of
 * memberships fences, reconciles and retires nothing.
 */

import { okAsync } from 'neverthrow'

import { type MembershipRowHub, MembershipRows } from '../membership-rows'

export const noRows: MembershipRowHub = {
  fenceMember: () => {},
  reconcileMember: () => okAsync(undefined),
  retireTenant: () => {},
}

/** The steps over `noRows`, which read no organisation. */
export const noMembershipRows = new MembershipRows(noRows, () => ({
  tenantId: undefined,
  member: () => okAsync(undefined),
  members: () => okAsync([]),
  pendingPurges: () => okAsync([]),
}))
