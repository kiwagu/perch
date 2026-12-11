/**
 * The database of one organisation the identity belongs to: the region `tenant:<key>`, in the
 * browser the database `indxdb://app-identity-<id>-t_<key>`, opened as a region space, and the
 * rows of its tables delivered by rows, kept in the same database. A command of such a table is
 * written by the rows' write path (its view and the outbox, under the lock every tab of the
 * browser shares), every other one into the region.
 */

import { errAsync, okAsync, type ResultAsync } from 'neverthrow'

import {
  type Command,
  type DataError,
  dataError,
  type LocalDb,
  publishChange,
  tenantRegionId,
  type WritePathPort,
} from '@workspace/data'
import { type RegionDoc, type ReplicaSchema, rowTablesOf } from '@workspace/replica'
import {
  LocalRowStore,
  type RowLocalStore,
  type RowPeers,
  RowWritePath,
  rowWriteLockName,
} from '@workspace/replica/rows'
import type { LockManagerLike } from '@workspace/replica/sync'

import { OpenRegion, openRegion, type RegionSpace, type RegionSpaceOptions } from './region-space'

/** The database and region of one organisation the identity belongs to, and its rows. */
export interface TenantSpace extends RegionSpace {
  readonly key: string
  /** The rows of its tables delivered by rows; none in a browser without Web Locks. */
  readonly rows: RowLocalStore | undefined
  /** Another tab changed the rows: this tab's readers of them read again. */
  rowsChanged(): void
}

export interface TenantSpaceOptions {
  readonly key: string
  /** The identity whose database it is: the rows' lock is named by it and the key. */
  readonly identity: string
  readonly openLocal: () => ResultAsync<LocalDb, DataError>
  readonly schema: ReplicaSchema
  /** The browser's Web Locks, which every tab's writes of rows take; none in an insecure page. */
  readonly locks: LockManagerLike | undefined
  /** The peers this tab stamps its writes of rows with. */
  readonly peers: RowPeers
  /** This tab wrote rows: the other tabs hear it, and the leader sends what waits. */
  readonly onRowsWritten: () => void
  readonly onError: (error: DataError) => void
}

/** Whether `command` writes a table delivered by rows. */
function writesRows<Params>(command: Command<Params>, schema: ReplicaSchema): boolean {
  return command.tables.some((table) => schema[table]?.rows !== undefined)
}

class OpenTenant extends OpenRegion implements TenantSpace {
  readonly rows: RowLocalStore | undefined
  readonly #local: LocalDb
  readonly #rowTables: readonly string[]
  readonly #writes: WritePathPort

  constructor(
    readonly key: string,
    region: RegionDoc,
    local: LocalDb,
    options: RegionSpaceOptions,
    tenant: TenantSpaceOptions,
  ) {
    super(region, local, options)
    this.#local = local
    this.#rowTables = rowTablesOf(tenant.schema, 'tenant')
    this.rows =
      tenant.locks === undefined
        ? undefined
        : new LocalRowStore({
            local,
            schema: tenant.schema,
            locks: tenant.locks,
            lockName: rowWriteLockName(tenant.identity, tenant.key),
          })

    const rowWrites =
      this.rows === undefined
        ? undefined
        : new RowWritePath({ store: this.rows, schema: tenant.schema, peers: tenant.peers })

    this.#writes = {
      run: (command, params, meta) => {
        if (!writesRows(command, tenant.schema)) {
          return super.writePath.run(command, params, meta)
        }

        return rowWrites === undefined
          ? errAsync(
              dataError(
                'data:WRITE_REJECTED',
                'Web Locks are not available in this browser, so rows cannot be written',
              ),
            )
          : rowWrites.run(command, params, meta).andTee(() => {
              publishChange(local, command.tables, 'command')
              tenant.onRowsWritten()
            })
      },
    }
  }

  override get writePath(): WritePathPort {
    return this.#writes
  }

  rowsChanged(): void {
    if (this.#rowTables.length > 0) {
      publishChange(this.#local, this.#rowTables, 'external')
    }
  }

  override unsent(): ResultAsync<boolean, DataError> {
    const rows = this.rows

    return super
      .unsent()
      .andThen((region) =>
        region || rows === undefined
          ? okAsync(region)
          : rows.outbox().map((entries) => entries.length > 0),
      )
  }
}

/** Opens the database of the organisation `key`, its region `tenant:<key>` and its rows. */
export function openTenantSpace(options: TenantSpaceOptions): ResultAsync<TenantSpace, DataError> {
  const region: RegionSpaceOptions = {
    openLocal: options.openLocal,
    ref: { kind: 'tenant', id: tenantRegionId(options.key) },
    schema: options.schema,
    onError: options.onError,
  }

  return openRegion(
    region,
    (doc, local) => new OpenTenant(options.key, doc, local, region, options),
  )
}
