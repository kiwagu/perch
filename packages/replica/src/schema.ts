import type { Region } from '@workspace/data'
import type { ReadRule, TableAbilities } from '@workspace/kernel'

/** The kind of a field: what the replica stores and merges for it. */
type ReplicaFieldKind =
  | { readonly kind: 'text' }
  | { readonly kind: 'list' }
  | { readonly kind: 'counter' }
  | { readonly kind: 'record'; readonly table: string }
  | { readonly kind: 'datetime' }
  | { readonly kind: 'plain' }

/**
 * What the replica knows about each field of a table: whether it is a mergeable CRDT
 * container, a reference to another record, a datetime, or a plain last-writer-wins value,
 * and whether devices may change it. A read-only field (`readonly`) is one a device sets when
 * it creates the record and never changes after: the gateway refuses a batch that changes it,
 * and only the server's own writes set it. The modeling stage derives this from the schema
 * annotations.
 */
export type ReplicaField = ReplicaFieldKind & { readonly readonly?: true }

/**
 * A table whose records only the server creates, changes and deletes (`-- @server-owned`): a
 * device's batch may change only the fields it leaves to devices in a record that exists.
 */
export interface ServerOwned {
  readonly deviceFields: readonly string[]
}

/**
 * Where a table delivered by rows keeps, beside its fields, what the row path needs: the prefix
 * its ids start with, the version only the server sets, the stamp of the write that set each plain
 * field, and the document of each mergeable text field, by field. None of these is a field.
 */
export interface RowColumns {
  readonly idPrefix: string
  readonly version: string
  readonly stamps: string
  readonly documents: Readonly<Record<string, string>>
}

/**
 * A replicated table: the region it belongs to, each of its fields, and who may write it. A table
 * with a read rule (`read`) is delivered by rows, each device receiving the rows its member may
 * read, and keeps its records in the region's database but never in the region's document; any
 * other table's records live in the documents of its region.
 */
export interface ReplicaTable extends TableAbilities {
  readonly region: Region
  readonly fields: Readonly<Record<string, ReplicaField>>
  readonly serverOwned?: ServerOwned
  readonly read?: ReadRule
  readonly rows?: RowColumns
}

export type ReplicaSchema = Readonly<Record<string, ReplicaTable>>

/** What a server-owned table leaves to devices; undefined for any other table, or a name that is none. */
export function serverOwnedOf(schema: ReplicaSchema, table: string): ServerOwned | undefined {
  return Object.hasOwn(schema, table) ? schema[table]?.serverOwned : undefined
}

/**
 * A field of a replicated table; undefined for a field the table does not have. Only the
 * schema's own entries count: a name every object inherits, such as `constructor`, is no field.
 */
export function fieldOf(
  schema: ReplicaSchema,
  table: string,
  field: string,
): ReplicaField | undefined {
  const fields = Object.hasOwn(schema, table) ? schema[table]?.fields : undefined

  return fields !== undefined && Object.hasOwn(fields, field) ? fields[field] : undefined
}

/** The fields of `table` a device may not change once the record exists, in the schema's order. */
export function readonlyFieldsOf(schema: ReplicaSchema, table: string): readonly string[] {
  const fields = Object.hasOwn(schema, table) ? schema[table]?.fields : undefined

  return fields === undefined
    ? []
    : Object.keys(fields).filter((field) => fields[field]?.readonly === true)
}

/** The replicated tables whose records live in documents of this region: none delivered by rows. */
export function tablesOf(schema: ReplicaSchema, region: Region): readonly string[] {
  return Object.keys(schema).filter(
    (table) => schema[table]?.region === region && schema[table]?.read === undefined,
  )
}

/** Whether `table` is a replicated table delivered by rows, in any region; a name that is none is not. */
export function isRowTable(schema: ReplicaSchema, table: string): boolean {
  return Object.hasOwn(schema, table) && schema[table]?.read !== undefined
}

/** The tables of this region delivered by rows: each has a read rule. */
export function rowTablesOf(schema: ReplicaSchema, region: Region): readonly string[] {
  return Object.keys(schema).filter(
    (table) => schema[table]?.region === region && schema[table]?.read !== undefined,
  )
}
