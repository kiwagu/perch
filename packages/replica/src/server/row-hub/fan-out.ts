/**
 * A row write's difference, computed in the tenant's turn for every subscription of the row's
 * region, the writer's own included: a subscription whose member reads the row as written gets it
 * in its form, unless what it holds or has queued holds it so already; one whose held or queued
 * rows hold a row its member may no longer read, or a deleted row, gets its removal. Each
 * difference is one unit, and the subscription's projected set advances as it is queued, so a
 * removal queued behind the create still waiting to be sent reaches the device after it. A
 * subscription a membership change fenced gets nothing.
 */

import { defineAbilityFor, type Member } from '@workspace/kernel'

import type { ReplicaSchema } from '../../schema'

import { effectiveRead } from './effective-read'
import { formOf, toUpsert } from './forms'
import type { TenantMember } from './row-authority.port'
import type { StoredRow } from './row-store.port'
import { enqueueRows, heldKey, type Subscription } from './subscriptions'
import { wholeUnit } from './units'
import type { HeldRow } from './visible-diff'

export interface FanOut {
  readonly subscriptions: readonly Subscription[]
  /** The tenant's members, by identity, as the directory holds them in the turn. */
  readonly members: ReadonlyMap<string, TenantMember>
  readonly schema: ReplicaSchema
  readonly table: string
  readonly id: string
  /** The row as written; none once it was deleted. */
  readonly row: StoredRow | undefined
  readonly frameBytes: number
}

/** What `member` may hold of `row` now; none when it may hold nothing. */
function viewOf(
  member: TenantMember | undefined,
  schema: ReplicaSchema,
  row: StoredRow | undefined,
): HeldRow | undefined {
  if (member === undefined || row === undefined) {
    return undefined
  }

  const actor: Member = { id: member.identity, role: member.role }

  return effectiveRead(actor, schema[row.table], row.values, false)
    ? { version: row.version, form: formOf(defineAbilityFor(actor, schema), row.table, row.values) }
    : undefined
}

export function fanOut(input: FanOut): void {
  const { table, id, row, frameBytes } = input
  const key = heldKey(table, id)

  for (const subscription of input.subscriptions.filter(({ fenced }) => !fenced)) {
    const now = viewOf(input.members.get(subscription.identity), input.schema, row)
    const before = subscription.projected.get(key)

    if (now !== undefined && row !== undefined) {
      if (before?.version !== now.version || before.form !== now.form) {
        enqueueRows(
          subscription,
          wholeUnit(subscription.envelope, [toUpsert(row, now)], [], frameBytes),
        )
        subscription.projected.set(key, now)
      }
    } else if (before !== undefined) {
      enqueueRows(subscription, wholeUnit(subscription.envelope, [], [{ table, id }], frameBytes))
      subscription.projected.delete(key)
    }
  }
}
