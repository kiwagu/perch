import type { LoroDoc } from 'loro-crdt'
import { err, ok, type Result } from 'neverthrow'

import { type DataError, dataError } from '@workspace/data'

import { documentValue } from '../../field-values'
import type { RegionRef } from '../../region-doc'
import { fieldOf, type ReplicaSchema, tablesOf } from '../../schema'

/** A value the server sets a field to. */
export type FieldValue = string | number | boolean | Date

/** What the server's plan of a change to one record reads: the region's document as it is, and the change. */
export interface PlanInput<Write> {
  /** The authoritative document of the region; planning never modifies it. */
  readonly doc: LoroDoc
  readonly region: RegionRef
  readonly schema: ReplicaSchema
  readonly write: Write
}

/** The fields a change of the server's sets on one record, and the ones it removes. */
export interface FieldChanges {
  /** The record's table, a replicated table of the region's kind. */
  readonly table: string
  /** The record's id within its table (`prf_…`). */
  readonly id: string
  /**
   * The fields to set, each a field of the table, and their values: a plain field takes the
   * value as it is, a datetime a `Date` (or its ISO string), a reference the id of the record
   * it references (or `table:id`), a text field its whole text.
   */
  readonly set: Readonly<Record<string, FieldValue>>
  /** The fields to remove, each a field of the table that `set` does not name. */
  readonly unset?: readonly string[]
}

export const refused = (message: string): Result<never, DataError> =>
  err(dataError('data:WRITE_REJECTED', message))

/** The table is one whose records live in regions of this region's kind. */
export function checkTable(
  { region, schema }: PlanInput<unknown>,
  table: string,
): Result<void, DataError> {
  return tablesOf(schema, region.kind).includes(table)
    ? ok(undefined)
    : refused(`${table} is not a table of ${region.kind} regions`)
}

/**
 * Why a field of the write cannot be set, or undefined when it can. A date that names no time
 * has no ISO form to store. A list or a counter changes only through its own operations. In a
 * private region every identity reference names the region's owner, the rule a device's batch
 * is held to as well, so the owner's devices can still edit the record afterwards.
 */
function unsettable(
  { region, schema }: PlanInput<unknown>,
  table: string,
  field: string,
  value: FieldValue,
): string | undefined {
  const kind = fieldOf(schema, table, field)

  if (!kind) {
    return `${field} is not a field of ${table}`
  }

  if (value instanceof Date && Number.isNaN(value.getTime())) {
    return `${table}.${field} is set to a date that names no time`
  }

  if (kind.kind === 'list' || kind.kind === 'counter') {
    return `${table}.${field} is a ${kind.kind}, which only its own operations change`
  }

  const foreign =
    region.kind === 'private' &&
    kind.kind === 'record' &&
    kind.table === 'identity' &&
    documentValue(schema, table, field, value) !== region.id

  return foreign ? `${table}.${field} names another identity than ${region.id}` : undefined
}

/**
 * Checks a change against the replica schema before anything is written: the table belongs to
 * the region's kind, each field it sets is one of its table's that a value can set, and each
 * field it removes is one of its table's that it does not also set.
 */
export function checkChanges(input: PlanInput<FieldChanges>): Result<void, DataError> {
  const { schema, write } = input
  const table = checkTable(input, write.table)

  if (table.isErr()) {
    return table
  }

  for (const [field, value] of Object.entries(write.set)) {
    const why = unsettable(input, write.table, field, value)

    if (why !== undefined) {
      return refused(why)
    }
  }

  for (const field of write.unset ?? []) {
    if (!fieldOf(schema, write.table, field)) {
      return refused(`${field} is not a field of ${write.table}`)
    }

    if (Object.hasOwn(write.set, field)) {
      return refused(`${write.table}.${field} is both set and removed`)
    }
  }

  return ok(undefined)
}
