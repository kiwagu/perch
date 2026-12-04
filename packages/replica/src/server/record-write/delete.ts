import type { Result } from 'neverthrow'

import type { DataError } from '@workspace/data'

import { recordKey } from '../../keys'
import type { AcceptPlan } from '../region-log'

import { checkTable, type PlanInput } from './checks'
import { planOf, serverFork } from './fork-plan'

/** A record the server deletes from a region. */
export interface RecordDelete {
  readonly table: string
  readonly id: string
}

/**
 * Plans the server's delete of a record of a region, as the server's peer on a fork of its
 * document: the plan holds the record's deletion and the update bytes. The table must be one of
 * the region's kind (else a `data:WRITE_REJECTED`); a record the region does not hold is no
 * change, and its plan is undefined. The region's document is never modified.
 */
export function planRecordDelete(
  input: PlanInput<RecordDelete>,
): Result<AcceptPlan | undefined, DataError> {
  const { doc, write } = input
  const entry = recordKey(write.table, write.id)

  return checkTable(input, write.table).map(() => {
    if (doc.getMap('records').get(entry) === undefined) {
      return undefined
    }

    const fork = serverFork(doc)

    fork.getMap('records').delete(entry)
    fork.commit()

    return planOf(doc, fork, [], [{ table: write.table, key: write.id, entry }])
  })
}
