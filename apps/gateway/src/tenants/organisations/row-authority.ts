/**
 * The row hub's way into an organisation's turn of memberships, and what it reads there: the
 * memberships the directory holds in that turn. A step of the row hub takes the organisation's
 * turn alone, never an identity's, so it waits for the membership changes asked before it and
 * no change waits for it in a cycle.
 */

import { err, ok, okAsync, type Result, type ResultAsync } from 'neverthrow'

import { type DataError, dataError, fromDriverValue, type LocalDb, recordId } from '@workspace/data'
import { membershipGeneration, tenantRole } from '@workspace/replica/protocol'
import type { RowAuthority, TenantMember, TenantTurn } from '@workspace/replica/server'
import { z } from '@workspace/zod'

import { OrganisationLookup } from '../organisation-lookup'
import { reading, type TenantRow, toTenant } from '../organisation-rows'
import tenantMemberStatement from '../surql/tenant-member.surql'
import tenantMembersStatement from '../surql/tenant-members.surql'

import type { MembershipTurns } from './turns'

/** A membership as the two statements answer it, the generation's id still a driver's value. */
const memberRow = z.object({
  role: tenantRole,
  generation: membershipGeneration.extend({ id: z.unknown() }),
})

/** What `tenant-member.surql` answers: the membership, or none. */
const memberFound = z.tuple([memberRow.nullish()])

/** What `tenant-members.surql` answers: every membership, each with its identity. */
const membersFound = z.tuple([z.array(memberRow.extend({ identity: z.unknown() }))])

/** A turn of no organisation: the key names none, so nobody is a member there. */
const nobody: TenantTurn = {
  tenantId: undefined,
  member: () => okAsync(undefined),
  members: () => okAsync([]),
  pendingPurges: () => okAsync([]),
}

export interface MembershipRowAuthorityOptions {
  /** The directory database, opened as the gateway's namespace user. */
  readonly directory: LocalDb
  /** The turns the changes of memberships take, shared with the organisations service. */
  readonly turns: MembershipTurns
}

export class MembershipRowAuthority implements RowAuthority {
  readonly #directory: LocalDb
  readonly #turns: MembershipTurns
  readonly #lookup: OrganisationLookup

  constructor(options: MembershipRowAuthorityOptions) {
    this.#directory = options.directory
    this.#turns = options.turns
    this.#lookup = new OrganisationLookup(options.directory)
  }

  /**
   * Resolves `key` to the ready organisation it names, then runs `step` in that organisation's
   * turn, once the key still names it there; a key that names no ready organisation, before the
   * turn or inside it (one that went whole and whose key another took meanwhile), gets a turn of
   * nobody.
   */
  inTurn<T>(
    key: string,
    step: (turn: TenantTurn) => ResultAsync<T, DataError>,
  ): ResultAsync<T, DataError> {
    return this.#readyTenant(key).andThen((before) =>
      before === undefined
        ? step(nobody)
        : this.#turns.ofTenants([before], () =>
            this.#readyTenant(key).andThen((now) =>
              step(now === before ? this.readsOf(before) : nobody),
            ),
          ),
    )
  }

  /** The id of the ready organisation `key` names, if any. */
  #readyTenant(key: string): ResultAsync<string | undefined, DataError> {
    return this.#lookup
      .tenantRow(key)
      .map((row: TenantRow | undefined) => (row?.status === 'ready' ? toTenant(row).id : undefined))
  }

  /**
   * What a step reads of organisation `tenantId`, afresh at each read, for a caller that already
   * holds its turn: a change of memberships reconciling the row hub.
   */
  readsOf(tenantId: string): TenantTurn {
    const tenant = recordId('tenant', tenantId)

    return {
      tenantId,
      member: (identity) =>
        reading(
          this.#directory.db.query(tenantMemberStatement, {
            tenant,
            identity: recordId('identity', identity),
          }),
          `could not read the membership of ${identity} in ${tenantId}`,
        ).andThen((answer) =>
          parsed(memberFound, answer, tenantId).map(([row]) =>
            row
              ? { identity, role: row.role, generation: generationOf(row.generation) }
              : undefined,
          ),
        ),
      members: () =>
        reading(
          this.#directory.db.query(tenantMembersStatement, { tenant }),
          `could not read the memberships of ${tenantId}`,
        ).andThen((answer) =>
          parsed(membersFound, answer, tenantId).map(([rows]) =>
            rows.map(
              (row): TenantMember => ({
                identity: String(fromDriverValue(row.identity)),
                role: row.role,
                generation: generationOf(row.generation),
              }),
            ),
          ),
        ),
      // The purge of a departed member's private rows comes with the visibility of rows.
      pendingPurges: () => okAsync([]),
    }
  }
}

/** A generation as the protocol names it: its id the membership's key. */
function generationOf(row: { readonly at: string; readonly id: unknown }) {
  return { at: row.at, id: String(fromDriverValue(row.id)) }
}

/** `answer` read by `schema`; one of another shape fails as a read. */
function parsed<T>(schema: z.ZodType<T>, answer: unknown, tenantId: string): Result<T, DataError> {
  const result = schema.safeParse(answer)

  return result.success
    ? ok(result.data)
    : err(dataError('data:QUERY_FAILED', `the memberships of ${tenantId} have an unknown shape`))
}
