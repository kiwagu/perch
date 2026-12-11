import { ResultAsync } from 'neverthrow'

import type { DataError } from '@workspace/data'
import { defineAbilityFor, type Member } from '@workspace/kernel'

import type { RegionRef } from '../../region-doc'
import { type ReplicaSchema, rowTablesOf } from '../../schema'

import { effectiveRead } from './effective-read'
import { formOf } from './forms'
import type { TenantMember } from './row-authority.port'
import type { RowStore, StoredRow } from './row-store.port'
import { heldKey } from './subscriptions'
import type { HeldRow } from './visible-diff'

/** The rows a member may hold, each with the form it receives, by held-set key. */
export type VisibleRows = ReadonlyMap<string, { readonly row: StoredRow; readonly held: HeldRow }>

/**
 * Every row of the region's tables delivered by rows that `member` reads (`effectiveRead`), each
 * with its form; none for a member the directory no longer holds.
 */
export function visibleRows(
  store: RowStore,
  schema: ReplicaSchema,
  ref: RegionRef,
  member: TenantMember | undefined,
): ResultAsync<VisibleRows, DataError> {
  const tables = member === undefined ? [] : rowTablesOf(schema, 'tenant')

  return ResultAsync.combine(tables.map((table) => store.rows(ref, table))).map((byTable) => {
    const visible = new Map<string, { readonly row: StoredRow; readonly held: HeldRow }>()

    if (member === undefined) {
      return visible
    }

    const actor: Member = { id: member.identity, role: member.role }
    const ability = defineAbilityFor(actor, schema)

    for (const row of byTable.flat()) {
      if (effectiveRead(actor, schema[row.table], row.values, false)) {
        visible.set(heldKey(row.table, row.id), {
          row,
          held: { version: row.version, form: formOf(ability, row.table, row.values) },
        })
      }
    }

    return visible
  })
}
