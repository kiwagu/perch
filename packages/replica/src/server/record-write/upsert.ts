import { type LoroDoc, LoroMap } from 'loro-crdt'
import { err, ok, type Result } from 'neverthrow'

import type { DataError } from '@workspace/data'

import { recordKey } from '../../keys'
import { serverOwnedOf } from '../../schema'
import type { AcceptPlan } from '../region-log'

import { checkChanges, type FieldChanges, type PlanInput, refused } from './checks'
import { commitChanges, planOf, projected, serverFork } from './fork-plan'

/**
 * A record the server writes as of an event: created when the region lacks it, and changed only
 * by a newer event, told by the number in the field `newer` names, which `set` gives.
 */
export interface RecordUpsert extends FieldChanges {
  readonly newer: string
}

/** What an upsert did: made the record, wrote a newer event into it, or met a newer one there. */
export type UpsertOutcome = 'created' | 'applied' | 'superseded'

export interface PlannedUpsert {
  readonly outcome: UpsertOutcome
  /** What the log accepts; undefined when the upsert changes nothing. */
  readonly plan: AcceptPlan | undefined
}

/**
 * The map a new record goes into: in a table only the server writes, one of the server's own,
 * since no device creates there and a fresh map leaves nothing hidden once the record is
 * deleted; in any other table the map every device derives from the key, so a device's create
 * of the same record merges with this one field by field, cleared of the fields a record deleted
 * under the key left hidden in it.
 */
function newRecord(input: PlanInput<RecordUpsert>, fork: LoroDoc, entry: string): LoroMap {
  const records = fork.getMap('records')

  if (serverOwnedOf(input.schema, input.write.table)) {
    return records.setContainer(entry, new LoroMap())
  }

  const record = records.ensureMergeableMap(entry)

  for (const field of record.keys().map(String)) {
    if (!Object.hasOwn(input.write.set, field)) {
      record.delete(field)
    }
  }

  return record
}

/**
 * Plans the server's write of an event into a record of a region. A record the region lacks is
 * created with the fields `set` gives (`created`). A record it holds takes `set` and `unset` in
 * its own map, never a new one, when the number its `newer` field holds is smaller than the
 * write's, or is no number (`applied`); an equal number is the same event again, `applied` with
 * no change, and a larger one a newer event, `superseded` with no change. The write is checked as
 * a set is (`checkChanges`), and `set` must give the `newer` field a finite number. A refused
 * write is a `data:WRITE_REJECTED`; the region's document is never modified.
 */
export function planRecordUpsert(input: PlanInput<RecordUpsert>): Result<PlannedUpsert, DataError> {
  const { doc, schema, write } = input
  const entry = recordKey(write.table, write.id)
  const checked = checkChanges(input)
  const order = write.set[write.newer]

  if (checked.isErr()) {
    return err(checked.error)
  }

  if (typeof order !== 'number' || !Number.isFinite(order)) {
    return refused(`${write.table}.${write.newer} is not set to a number`)
  }

  const held: unknown = doc.getMap('records').get(entry)
  const stored: unknown = held instanceof LoroMap ? held.get(write.newer) : undefined

  if (held !== undefined && !(held instanceof LoroMap)) {
    return refused(`${entry} is not a record of ${input.region.id}`)
  }

  if (typeof stored === 'number' && stored >= order) {
    return ok({ outcome: stored > order ? 'superseded' : 'applied', plan: undefined })
  }

  const fork = serverFork(doc)
  const record =
    held === undefined
      ? newRecord(input, fork, entry)
      : (fork.getMap('records').get(entry) as LoroMap)
  const changes = held === undefined ? { ...write, unset: [] } : write

  return commitChanges(schema, fork, entry, record, changes).map(() => ({
    outcome: held === undefined ? 'created' : 'applied',
    plan: planOf(doc, fork, [projected(schema, write, entry, record)], []),
  }))
}
