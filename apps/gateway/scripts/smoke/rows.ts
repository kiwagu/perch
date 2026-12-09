/**
 * Row commands as the smoke's devices write them: a compiled command turned into a command on
 * the row path by the device's own builder, from the replica metadata (each set stamped past what
 * the device holds, a text field's change as an update of its own document), and a create under
 * an id bound to its creator. Nothing here names a table.
 */

import type { Result } from 'neverthrow'

import type { Command, DataError } from '@workspace/data'
import { allocateBoundId } from '@workspace/ids'
import type { ReplicaSchema } from '@workspace/replica'
import {
  type BaseRow,
  type OutboxEntry,
  type RowPeers,
  toRowCommand,
} from '@workspace/replica/rows'

/** A fresh id of a row of `table`, bound to `creator` (an identity id) by the seed answered with it. */
export async function newRowId(
  schema: ReplicaSchema,
  table: string,
  creator: string,
): Promise<{ readonly id: string; readonly seed: string }> {
  const prefix = schema[table]?.rows?.idPrefix

  if (prefix === undefined) {
    throw new Error(`${table} is not delivered by rows`)
  }

  return allocateBoundId(prefix, creator)
}

/**
 * `command` with `params` as a row command written under `peers`, over `base`, what the device
 * holds of the row: none for a create, which carries the `seed` of its id.
 */
export function rowCommandOf<Params>(
  schema: ReplicaSchema,
  command: Command<Params>,
  params: Params,
  {
    peers,
    base,
    seed,
  }: { readonly peers: RowPeers; readonly base?: BaseRow | undefined; readonly seed?: string },
): Result<OutboxEntry, DataError> {
  return toRowCommand({
    command,
    params,
    schema,
    peers,
    meta: seed === undefined ? {} : { seed },
    local: { base, pending: [] },
  })
}
