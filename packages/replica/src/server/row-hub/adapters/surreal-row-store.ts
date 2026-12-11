/**
 * `RowStore` over the gateway's tenant databases (`RegionDatabases`): each row lives in its
 * table, its stamps, its documents and its version in the mechanism columns the replica metadata
 * names (`rows`), and a deleted row leaves a `_row_tombstone`. No statement names a table: the
 * table comes from the metadata, as a parameter.
 */

import { err, errAsync, ok, Result, ResultAsync } from 'neverthrow'

import {
  type DataError,
  dataError,
  fromDriverValue,
  type LocalDb,
  recordRef,
} from '@workspace/data'
import { z } from '@workspace/zod'

import { toColumns } from '../../../projection-values'
import type { RegionRef } from '../../../region-doc'
import { bytesOf, type RowValue, rowValue, stamp } from '../../../rows'
import type { ReplicaSchema } from '../../../schema'
import { acceptRefusal } from '../../accept-refusal'
import type { RegionDatabases } from '../../region-databases'
import { SERVER_PEER } from '../../server-peer'
import type { RowStore, RowWrite, StoredRow } from '../row-store.port'

import rowReadStatement from './surql/row-read.surql'
import rowRemoveStatement from './surql/row-remove.surql'
import rowTombstonedStatement from './surql/row-tombstoned.surql'
import rowWriteStatement from './surql/row-write.surql'
import tableRowsStatement from './surql/table-rows.surql'

const stamps = z.record(z.string(), stamp)

/** Whether a statement's answer is a row: an object, not NONE or a list. */
const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export interface SurrealRowStoreOptions {
  readonly databases: RegionDatabases
  readonly schema: ReplicaSchema
}

export class SurrealRowStore implements RowStore {
  readonly #databases: RegionDatabases
  readonly #schema: ReplicaSchema

  constructor(options: SurrealRowStoreOptions) {
    this.#databases = options.databases
    this.#schema = options.schema
  }

  rows(region: RegionRef, table: string): ResultAsync<readonly StoredRow[], DataError> {
    return this.#query(region, `could not read the rows of ${table}`, (local) =>
      local.db.query<[Array<Record<string, unknown>>]>(tableRowsStatement, { table }),
    ).andThen(([rows]) => Result.combine(rows.map((row) => this.#stored(table, row))))
  }

  row(region: RegionRef, table: string, id: string): ResultAsync<StoredRow | undefined, DataError> {
    return this.#query(region, `could not read ${table}:${id}`, (local) =>
      local.db.query<[Record<string, unknown> | undefined]>(rowReadStatement, { table, id }),
    ).andThen(([row]) =>
      row === undefined || row === null ? ok(undefined) : this.#stored(table, row),
    )
  }

  write(region: RegionRef, write: RowWrite): ResultAsync<StoredRow, DataError> {
    const columns = this.#schema[write.table]?.rows

    if (columns === undefined) {
      return errAsync(dataError('data:WRITE_REJECTED', `${write.table} is not delivered by rows`))
    }

    const values = Object.fromEntries(
      Object.entries(write.values).map(([field, value]) => [field, value ?? undefined]),
    )
    const documents: Record<string, Uint8Array> = {}

    for (const [field, bytes] of Object.entries(write.documents)) {
      const column = columns.documents[field]

      if (column === undefined) {
        return errAsync(dataError('data:WRITE_REJECTED', `${write.table}.${field} has no document`))
      }

      documents[column] = bytes
    }

    const content = {
      ...toColumns(this.#schema, write.table, values),
      [columns.stamps]: write.stamps,
      ...documents,
    }

    return this.#query(
      region,
      `could not write ${write.table}:${write.id}`,
      (local) =>
        local.db.query<unknown[]>(rowWriteStatement, {
          region: region.id,
          identity: write.identity,
          peers: write.peers,
          server_peer: SERVER_PEER,
          table: write.table,
          id: write.id,
          create: write.create,
          version: columns.version,
          content,
        }),
      'data:WRITE_FAILED',
    )
      .mapErr((error) =>
        error.cause === undefined
          ? error
          : acceptRefusal(region.id, error.cause, `${write.table}:${write.id}`),
      )
      .andThen((results) => {
        // The transaction's statements answer NONE or lists, but its closing SELECT the row.
        const row = results.findLast(isRecord)

        return isRecord(row)
          ? this.#stored(write.table, row)
          : err(
              dataError('data:WRITE_FAILED', `${write.table}:${write.id} is gone after its write`),
            )
      })
  }

  remove(region: RegionRef, table: string, id: string): ResultAsync<void, DataError> {
    return this.#query(
      region,
      `could not delete ${table}:${id}`,
      (local) => local.db.query(rowRemoveStatement, { table, id }),
      'data:WRITE_FAILED',
    ).map(() => undefined)
  }

  tombstoned(region: RegionRef, table: string, id: string): ResultAsync<boolean, DataError> {
    return this.#query(region, `could not read the tombstone of ${table}:${id}`, (local) =>
      local.db.query<[boolean]>(rowTombstonedStatement, { table, id }),
    ).map(([found]) => found === true)
  }

  /** Runs `use` on the region's database, which it holds for that long. */
  #query<T>(
    region: RegionRef,
    message: string,
    use: (local: LocalDb) => PromiseLike<T>,
    code: 'data:QUERY_FAILED' | 'data:WRITE_FAILED' = 'data:QUERY_FAILED',
  ): ResultAsync<T, DataError> {
    return this.#databases.acquire(region).andThen((handle) =>
      ResultAsync.fromPromise(
        Promise.resolve(use(handle.local)).finally(() => handle.release()),
        (cause) => dataError(code, message, cause),
      ),
    )
  }

  /** A row of `table` as the driver reads it, in the shape every reader of the store takes. */
  #stored(table: string, row: Readonly<Record<string, unknown>>): Result<StoredRow, DataError> {
    const rules = this.#schema[table]
    const id = recordRef(row['id'])?.key
    const kept = stamps.safeParse(row[rules?.rows?.stamps ?? ''] ?? {})

    if (rules?.rows === undefined || id === undefined || !kept.success) {
      return err(dataError('data:QUERY_FAILED', `a row of ${table} has an unknown shape`))
    }

    const values: Record<string, RowValue> = {}

    for (const field of Object.keys(rules.fields)) {
      const value = row[field]

      if (value !== undefined) {
        const json = rowValueOf(value)

        if (json === undefined) {
          return err(dataError('data:QUERY_FAILED', `${table}:${id}.${field} is not plain data`))
        }

        values[field] = json
      }
    }

    const documents: Record<string, Uint8Array<ArrayBuffer>> = {}

    for (const [field, column] of Object.entries(rules.rows.documents)) {
      const bytes = bytesOf(row[column])

      if (bytes !== undefined) {
        documents[field] = bytes
      }
    }

    return ok({
      table,
      id,
      version: Number(row[rules.rows.version] ?? 0),
      values,
      stamps: kept.data,
      documents,
    })
  }
}

/** A driver value as a row carries it on the wire; undefined when it is not plain data. */
function rowValueOf(value: unknown): RowValue | undefined {
  const reference = recordRef(value)

  if (reference !== undefined) {
    return `${reference.table}:${reference.key}`
  }

  const plain = fromDriverValue(value)
  const parsed = rowValue.safeParse(plain instanceof Date ? plain.toISOString() : plain)

  return parsed.success ? parsed.data : undefined
}
