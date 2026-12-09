/**
 * The server's store of the rows of tables delivered by rows, in each tenant's database: what
 * the row hub reads to answer a subscribe and judge a command, and writes once a command passed.
 * A row keeps its plain values, its stamps, its documents and its version beside each other; a
 * deleted row leaves a tombstone. Each write is one transaction.
 */

import type { ResultAsync } from 'neverthrow'

import type { DataError } from '@workspace/data'

import type { RegionRef } from '../../region-doc'
import type { RowValue, Stamp } from '../../rows'

/** A row as the server holds it: values as JSON, a reference as `table:key`, a datetime as ISO text. */
export interface StoredRow {
  readonly table: string
  readonly id: string
  readonly version: number
  /** The table's own fields, mechanism columns left out. */
  readonly values: Readonly<Record<string, RowValue>>
  /** The stamp of each scalar field's last set; a field with none holds its default. */
  readonly stamps: Readonly<Record<string, Stamp>>
  /** Each text field's own document, by field. */
  readonly documents: Readonly<Record<string, Uint8Array<ArrayBuffer>>>
}

/**
 * A command's write, once judged: the values it changes (each text field with its document's
 * materialization), the row's stamps and documents as they are after it, and the peers it wrote
 * under, which bind to `identity` in the region.
 */
export interface RowWrite {
  readonly table: string
  readonly id: string
  readonly identity: string
  /** A create makes the row, filling the defaults of the fields it leaves unset; any other write needs the row. */
  readonly create: boolean
  /** The changed values; `null` unsets a field. */
  readonly values: Readonly<Record<string, RowValue>>
  readonly stamps: Readonly<Record<string, Stamp>>
  readonly documents: Readonly<Record<string, Uint8Array>>
  readonly peers: readonly string[]
}

export interface RowStore {
  /** Every row of `table` in the region's database. */
  rows(region: RegionRef, table: string): ResultAsync<readonly StoredRow[], DataError>
  /** The row `id` of `table`; none when it is absent. */
  row(region: RegionRef, table: string, id: string): ResultAsync<StoredRow | undefined, DataError>
  /**
   * Writes `write` in one transaction: binds its peers (one bound to another identity, or the
   * server's own, refuses the whole write), writes the row and moves its version one past the
   * stored one, and answers the row as written. The table's own checks judge the merged row; a
   * refused write writes nothing and fails `data:WRITE_REJECTED`, its message starting with
   * `peer` for a peer it may not write under.
   */
  write(region: RegionRef, write: RowWrite): ResultAsync<StoredRow, DataError>
  /** Deletes the row and leaves its tombstone, in one transaction. */
  remove(region: RegionRef, table: string, id: string): ResultAsync<void, DataError>
  /** Whether the row was deleted. */
  tombstoned(region: RegionRef, table: string, id: string): ResultAsync<boolean, DataError>
}
