/**
 * The row hub the gateway serves: over the organisations' databases, as the region hub is, and
 * entering each organisation's turn of memberships through the directory.
 */

import type { LocalDb } from '@workspace/data'
import { createLogger } from '@workspace/logger'
import type { Clock, ReplicaSchema } from '@workspace/replica'
import { RowHub, SurrealRowStore } from '@workspace/replica/server'

import { MembershipRowAuthority, type MembershipTurns } from '../tenants/organisations'
import { regionDatabases } from '../tenants/region-databases'
import type { TenantDatabases } from '../tenants/tenant-databases'

export interface RowHubParts {
  /** The directory database, opened as the gateway's namespace user. */
  readonly directory: LocalDb
  readonly databases: Pick<TenantDatabases, 'acquire'>
  /** The turns the changes of memberships take, shared with the organisations service. */
  readonly turns: MembershipTurns
  readonly schema: ReplicaSchema
  readonly clock: Clock
}

export function rowHubOf(parts: RowHubParts): RowHub {
  const log = createLogger('row-hub')

  return new RowHub({
    store: new SurrealRowStore({
      databases: regionDatabases(parts.directory, parts.databases),
      schema: parts.schema,
    }),
    authority: new MembershipRowAuthority({ directory: parts.directory, turns: parts.turns }),
    schema: parts.schema,
    clock: parts.clock,
    // The code and the hub's own message, never the cause: a row's values may hold anything.
    onError: (error) => log.error({ code: error.code }, error.message),
  })
}
