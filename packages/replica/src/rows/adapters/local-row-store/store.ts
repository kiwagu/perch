/**
 * `RowLocalStore` over a device's tenant database (`LocalDb`): the view rows live in their own
 * tables, with the version, the stamps and the documents in the mechanism columns the replica
 * metadata names; the base in `_row_base`, the outbox in `_row_outbox`. Every change is one
 * transaction, made under one exclusive lock over the database's rows, which every tab of the
 * identity asks for by the same name. No statement names a table: it comes as a parameter.
 */

import { errAsync, ok, okAsync, type Result, ResultAsync } from 'neverthrow'

import { type DataError, dataError, type LocalDb } from '@workspace/data'
import { z } from '@workspace/zod'

import { messageOf } from '../../../failure'
import { toColumns } from '../../../projection-values'
import { type ReplicaSchema, rowTablesOf } from '../../../schema'
import type { LockManagerLike } from '../../../sync'
import { baseOfUpsert } from '../../base-of-upsert'
import type { RowRemoval, RowUpsert } from '../../messages'
import type {
  BaseRow,
  InventoryEntry,
  LocalRow,
  OutboxEntry,
  PreparedWrite,
  RowLocalStore,
  ViewRow,
} from '../../row-local-store.port'
import { mergeView } from '../../view-merge'

import {
  baseOf,
  entryOf,
  inventoryRow,
  parsed,
  type StoredLocalRow,
  storedBase,
  storedEntry,
} from './stored-rows'
import clearStatement from './surql/row-local-clear.surql'
import commitStatement from './surql/row-local-commit.surql'
import inventoryStatement from './surql/row-local-inventory.surql'
import outboxStatement from './surql/row-local-outbox.surql'
import readStatement from './surql/row-local-read.surql'
import viewCheckStatement from './surql/row-local-view-check.surql'

export interface LocalRowStoreOptions {
  readonly local: LocalDb
  readonly schema: ReplicaSchema
  readonly locks: LockManagerLike
  /** The lock over this database's rows, the same in every tab. */
  readonly lockName: string
}

/** The exclusive lock over the rows of identity `identity`'s database of organisation `key`. */
export const rowWriteLockName = (identity: string, key: string): string =>
  `perch-rows:${identity}:${key}`

/** One row's change in a commit: its view again, and its base when `rebase` holds. */
interface RowChange {
  readonly table: string
  readonly id: string
  readonly view?: Record<string, unknown>
  readonly rebase: boolean
  readonly base?: Record<string, unknown>
}

/**
 * A row's change to settle, with the pending commands it drops; `bare`, the same change with the
 * view of its base alone, when its view merges pending commands it keeps.
 */
interface SettledChange {
  readonly change: RowChange
  readonly dropped: readonly OutboxEntry[]
  readonly bare?: RowChange
}

/** What the view check throws once the table took the row, as SurrealDB reports a THROW. */
const VIEW_TAKEN = /^An error occurred: view-taken$/

export class LocalRowStore implements RowLocalStore {
  readonly #local: LocalDb
  readonly #schema: ReplicaSchema
  readonly #locks: LockManagerLike
  readonly #lockName: string

  constructor(options: LocalRowStoreOptions) {
    this.#local = options.local
    this.#schema = options.schema
    this.#locks = options.locks
    this.#lockName = options.lockName
  }

  inventory(): ResultAsync<readonly InventoryEntry[], DataError> {
    // Under the lock: a change in flight is listed whole, never before its commit.
    return this.#exclusive(() =>
      this.#query((db) => db.query<[unknown[]]>(inventoryStatement)).andThen(([rows]) =>
        parsed(z.array(inventoryRow), rows).map((entries) =>
          entries.map(({ table, row, version, form }) => ({ table, id: row, version, form })),
        ),
      ),
    )
  }

  outbox(): ResultAsync<readonly OutboxEntry[], DataError> {
    return this.#query((db) =>
      db.query<[Array<{ readonly entry: unknown }>]>(outboxStatement),
    ).andThen(([rows]) =>
      parsed(
        z.array(storedEntry),
        rows.map(({ entry }) => entry),
      ).map((entries) => entries.map(entryOf)),
    )
  }

  localWrite(
    table: string,
    id: string,
    prepare: (local: LocalRow) => Result<PreparedWrite, DataError>,
  ): ResultAsync<OutboxEntry, DataError> {
    return this.#exclusive(() =>
      this.#read(table, id)
        .andThen((local) => prepare(local))
        .andThen(({ entry, view }) =>
          this.#commit([this.#viewChange(table, id, view)], [], entry).map(() => entry),
        ),
    )
  }

  applyUnit(
    upserts: readonly RowUpsert[],
    removals: readonly RowRemoval[],
    current: () => boolean = () => true,
  ): ResultAsync<readonly OutboxEntry[], DataError> {
    const none = okAsync<readonly OutboxEntry[], DataError>([])

    // Asked as the lock lets the unit in, and again right before its commit is sent.
    return this.#exclusive(() =>
      current()
        ? ResultAsync.combine([
            ...removals.map(({ table, id }) => this.#removal(table, id)),
            ...upserts.map((upsert) => this.#upsert(upsert)),
          ]).andThen((changes) => (current() ? this.#settle(changes) : none))
        : none,
    )
  }

  close(cid: string): ResultAsync<void, DataError> {
    return this.#exclusive(() => this.#commit([], [cid]))
  }

  dropRow(table: string, id: string): ResultAsync<readonly OutboxEntry[], DataError> {
    return this.#exclusive(() =>
      this.#removal(table, id).andThen((change) => this.#settle([change])),
    )
  }

  downgrade(table: string, id: string): ResultAsync<readonly OutboxEntry[], DataError> {
    return this.#exclusive(() =>
      this.#read(table, id).andThen(({ base, pending }) => {
        const plain: BaseRow | undefined =
          base === undefined
            ? undefined
            : { table, id, version: base.version, form: 'plain', values: base.values }

        return this.#settle([{ change: this.#rowChange(table, id, plain, []), dropped: pending }])
      }),
    )
  }

  dropPending(table: string, id: string): ResultAsync<readonly OutboxEntry[], DataError> {
    return this.#exclusive(() =>
      this.#read(table, id).andThen(({ base, pending }) =>
        this.#settle([{ change: this.#rowChange(table, id, base, []), dropped: pending }]),
      ),
    )
  }

  clearRows(): ResultAsync<void, DataError> {
    return this.#exclusive(() =>
      this.#query(
        (db) => db.query(clearStatement, { tables: rowTablesOf(this.#schema, 'tenant') }),
        'data:WRITE_FAILED',
      ).map(() => undefined),
    )
  }

  /** A removal: the row goes with its pending commands. */
  #removal(table: string, id: string) {
    return this.#read(table, id).map(({ pending }) => ({
      change: this.#rowChange(table, id, undefined, []),
      dropped: pending,
    }))
  }

  /**
   * An upsert becomes the row's base. A writer's keeps the row's pending commands, merged on top
   * in the view; a reader's drops them, as the member may no longer write the row.
   */
  #upsert(upsert: RowUpsert): ResultAsync<SettledChange, DataError> {
    const { table, id } = upsert
    const base = baseOfUpsert(upsert)

    return this.#read(table, id).map(({ pending }) => {
      const kept = upsert.form === 'writer' ? pending : []

      return {
        change: this.#rowChange(table, id, base, kept),
        dropped: upsert.form === 'writer' ? [] : pending,
        ...(kept.length === 0 ? {} : { bare: this.#rowChange(table, id, base, []) }),
      }
    })
  }

  /**
   * Commits `changes` in one transaction, their dropped commands leaving the outbox; answers those.
   * Should the table refuse a row's view with the pending commands it keeps merged on top, as two
   * edits each within a field's limit may pass it together, that row shows its base alone and
   * the commit is made again: its commands stay in the outbox for the gateway to judge.
   */
  #settle(changes: readonly SettledChange[]): ResultAsync<readonly OutboxEntry[], DataError> {
    const dropped = changes.flatMap((each) => each.dropped)
    const commit = (rows: readonly RowChange[]) =>
      this.#commit(
        rows,
        dropped.map(({ cid }) => cid),
      ).map(() => dropped)

    return commit(changes.map(({ change }) => change)).orElse((error) =>
      this.#takenViews(changes).andThen((rows) =>
        rows === undefined ? errAsync(error) : commit(rows),
      ),
    )
  }

  /**
   * The changes, each view that merges pending commands and that the table refuses replaced by
   * its row's base alone; none when the table takes every such view.
   */
  #takenViews(
    changes: readonly SettledChange[],
  ): ResultAsync<readonly RowChange[] | undefined, DataError> {
    return ResultAsync.combine(
      changes.map(({ change, bare }) =>
        bare === undefined || change.view === undefined
          ? okAsync<RowChange, DataError>(change)
          : this.#takes(change).map((taken) => (taken ? change : bare)),
      ),
    ).map((rows) => (rows.some((row, at) => row !== changes[at]?.change) ? rows : undefined))
  }

  /** Whether the table takes `change`'s view row: written in a transaction that never commits. */
  #takes({ table, id, view }: RowChange): ResultAsync<boolean, DataError> {
    return ResultAsync.fromSafePromise(
      Promise.resolve(this.#local.db.query(viewCheckStatement, { table, id, view })).then(
        () => false,
        (cause: unknown) => VIEW_TAKEN.test(messageOf(cause)),
      ),
    )
  }

  /** The change that makes `base` the row's base and rebuilds its view with `pending` on top. */
  #rowChange(
    table: string,
    id: string,
    base: BaseRow | undefined,
    pending: readonly OutboxEntry[],
  ): RowChange {
    const view = this.#viewChange(table, id, mergeView(table, id, base, pending))

    return base === undefined
      ? { ...view, rebase: true }
      : {
          ...view,
          rebase: true,
          base: {
            table,
            row: id,
            version: base.version,
            form: base.form,
            values: base.values,
            ...(base.stamps === undefined ? {} : { stamps: base.stamps }),
            ...(base.documents === undefined ? {} : { documents: base.documents }),
          },
        }
  }

  /** The change that writes `view` as the row's view row, its base left as it is. */
  #viewChange(table: string, id: string, view: ViewRow | null): RowChange {
    return view === null
      ? { table, id, rebase: false }
      : { table, id, rebase: false, view: this.#columnsOf(view) }
  }

  /** A view row as its table's columns: its values, its version, and a writer's stamps and documents. */
  #columnsOf(view: ViewRow): Record<string, unknown> {
    const columns = this.#schema[view.table]?.rows
    const values = Object.fromEntries(
      Object.entries(view.values).filter(([, value]) => value !== null),
    )
    const documents = Object.entries(view.documents ?? {}).flatMap(
      ([field, document]): Array<[string, Uint8Array]> => {
        const column = columns?.documents[field]

        return column === undefined ? [] : [[column, document]]
      },
    )

    return {
      ...toColumns(this.#schema, view.table, values),
      [columns?.version ?? 'row_version']: view.version,
      ...(view.stamps === undefined ? {} : { [columns?.stamps ?? 'row_stamps']: view.stamps }),
      ...Object.fromEntries(documents),
    }
  }

  #read(table: string, id: string): ResultAsync<LocalRow, DataError> {
    return this.#query((db) => db.query<[StoredLocalRow]>(readStatement, { table, id })).andThen(
      ([found]) => {
        const pending = parsed(
          z.array(storedEntry),
          found.pending.map(({ entry }) => entry),
        )
        const base: Result<BaseRow | undefined, DataError> =
          found.base === undefined || found.base === null
            ? ok(undefined)
            : parsed(storedBase, found.base).map(baseOf)

        return base.andThen((confirmed) =>
          pending.map((entries) => ({ base: confirmed, pending: entries.map(entryOf) })),
        )
      },
    )
  }

  #commit(
    rows: readonly RowChange[],
    close: readonly string[],
    append?: OutboxEntry,
  ): ResultAsync<void, DataError> {
    return this.#query(
      (db) =>
        db.query(commitStatement, {
          rows,
          close,
          ...(append === undefined ? {} : { append }),
        }),
      'data:WRITE_FAILED',
    ).map(() => undefined)
  }

  /** Runs `use` on the database; a failure is `code`. */
  #query<T>(
    use: (db: LocalDb['db']) => PromiseLike<T>,
    code: 'data:QUERY_FAILED' | 'data:WRITE_FAILED' = 'data:QUERY_FAILED',
  ): ResultAsync<T, DataError> {
    return ResultAsync.fromPromise(Promise.resolve(use(this.#local.db)), (cause) =>
      dataError(code, 'could not reach the rows of this device', cause),
    )
  }

  /** Runs `work` holding the exclusive lock over this database's rows. */
  #exclusive<T>(work: () => ResultAsync<T, DataError>): ResultAsync<T, DataError> {
    const held = new Promise<Result<T, DataError>>((resolve, reject) => {
      this.#locks
        .request(this.#lockName, { mode: 'exclusive' }, async () => {
          resolve(await work())
        })
        .catch(reject)
    })

    return ResultAsync.fromPromise(held, (cause) =>
      dataError('data:WRITE_FAILED', 'the rows lock failed', cause),
    ).andThen((outcome) => outcome)
  }
}
