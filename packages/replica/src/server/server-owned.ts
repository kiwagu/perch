import { LoroMap } from 'loro-crdt'

import type { RejectReason } from '../protocol'
import { sameValue } from '../same-value'
import { type ReplicaSchema, serverOwnedOf } from '../schema'

/** Why a batch is refused, and the record or field it is refused for. */
interface Breach {
  readonly reason: RejectReason
  readonly detail: string
}

/**
 * Why a device's batch may not leave a record of a server-owned table as it does, or undefined
 * when it may (or the table is not server-owned). `previous` is what the region's document holds
 * under `entry` before the batch and `record` what it holds after; the caller judges no record
 * that is missing on both sides. Only the server creates, deletes and changes such a record: a
 * device that creates or deletes one, or puts another map or a value in its place, is refused
 * the action (`forbidden-action`, `<entry>:create|delete|replace`), and one that sets, changes or
 * removes a field the table does not leave to devices is refused that field (`readonly-field`).
 * A field changed and changed back, as an undo brings it, is no change.
 */
export function serverOwnedBreach(
  schema: ReplicaSchema,
  entry: string,
  table: string,
  previous: unknown,
  record: unknown,
): Breach | undefined {
  const owned = serverOwnedOf(schema, table)

  if (owned === undefined) {
    return undefined
  }

  if (previous === undefined || record === undefined) {
    return {
      reason: 'forbidden-action',
      detail: `${entry}:${previous === undefined ? 'create' : 'delete'}`,
    }
  }

  if (!(record instanceof LoroMap) || !(previous instanceof LoroMap) || record.id !== previous.id) {
    return { reason: 'forbidden-action', detail: `${entry}:replace` }
  }

  const value = record.toJSON() as Record<string, unknown>
  const prior = previous.toJSON() as Record<string, unknown>
  const changed = [...new Set([...Object.keys(prior), ...Object.keys(value)])].find(
    (field) => !owned.deviceFields.includes(field) && !sameValue(value[field], prior[field]),
  )

  return changed === undefined
    ? undefined
    : { reason: 'readonly-field', detail: `${entry}.${changed}` }
}
