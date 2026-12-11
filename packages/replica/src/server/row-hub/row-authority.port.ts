/**
 * Who the row hub asks about a tenant's members, and the one way it enters a tenant's turn. The
 * turn is the boundary of row authority: a subscribe and a command are judged in the turn of the
 * tenant their region names, after the membership changes ordered before them, and each reads
 * the members afresh there. No actor is cached.
 */

import type { ResultAsync } from 'neverthrow'

import type { DataError } from '@workspace/data'
import type { TenantRole } from '@workspace/kernel'

import type { MembershipGeneration } from '../../protocol'

/** An identity's membership of the tenant, as the directory holds it in the turn. */
export interface TenantMember {
  readonly identity: string
  readonly role: TenantRole
  readonly generation: MembershipGeneration
}

/** What a step reads in the tenant's turn. */
export interface TenantTurn {
  /** The tenant the key named when the turn came; none when it named no tenant. */
  readonly tenantId: string | undefined
  /** The membership of `identity`; none when it is no member. A failed read fails the step. */
  member(identity: string): ResultAsync<TenantMember | undefined, DataError>
  /** Every membership of the tenant. */
  members(): ResultAsync<readonly TenantMember[], DataError>
  /** The identities whose private rows wait for their purge. */
  pendingPurges(): ResultAsync<readonly string[], DataError>
}

export interface RowAuthority {
  /**
   * Runs `step` in the turn of the tenant the region key `key` names, once the turns before it
   * ended: the key is resolved to the tenant's id before the turn is asked for, and checked again
   * inside it. The only entry point that acquires a turn; a step never asks for another.
   */
  inTurn<T>(
    key: string,
    step: (turn: TenantTurn) => ResultAsync<T, DataError>,
  ): ResultAsync<T, DataError>
}
