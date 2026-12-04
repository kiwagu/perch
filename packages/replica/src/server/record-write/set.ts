import { LoroMap } from 'loro-crdt'
import { err, type Result } from 'neverthrow'

import type { DataError } from '@workspace/data'

import { recordKey } from '../../keys'
import type { AcceptPlan } from '../region-log'

import { checkChanges, type FieldChanges, type PlanInput, refused } from './checks'
import { commitChanges, planOf, projected, serverFork } from './fork-plan'

/** A change of the server's own to one record the region holds: the fields it sets and removes. */
export type RecordWrite = FieldChanges

/**
 * Builds a change of the server's own to one record of a region, as the log accepts it: the
 * fields are set and removed on a fork of the region's document that writes as the server's
 * peer, and the plan holds the record's projection, the update bytes and the version after the
 * change. The write is checked against the replica schema first (`checkChanges`), and the
 * region must hold the record. A refused write is a `data:WRITE_REJECTED` and changes nothing. A
 * write that leaves every field as it is makes no change, and its plan is undefined.
 */
export function planRecordWrite(
  input: PlanInput<RecordWrite>,
): Result<AcceptPlan | undefined, DataError> {
  const { doc, region, schema, write } = input
  const entry = recordKey(write.table, write.id)
  const checked = checkChanges(input)

  if (checked.isErr()) {
    return err(checked.error)
  }

  const fork = serverFork(doc)
  const found: unknown = fork.getMap('records').get(entry)

  if (!(found instanceof LoroMap)) {
    return refused(`${entry} is not a record of ${region.id}`)
  }

  const record = found as LoroMap

  return commitChanges(schema, fork, entry, record, write).map(() =>
    planOf(doc, fork, [projected(schema, write, entry, record)], []),
  )
}
