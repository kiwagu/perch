import type { LoroDoc, LoroMap } from 'loro-crdt'
import { Result } from 'neverthrow'

import { type DataError, dataError } from '@workspace/data'

import { messageOf } from '../../failure'
import { writeField } from '../../field-values'
import { toColumns } from '../../projection-values'
import type { ReplicaSchema } from '../../schema'
import type { AcceptPlan, DeletedRow, ProjectedRow } from '../region-log'
import { SERVER_PEER } from '../server-peer'

import type { FieldChanges } from './checks'

/** A fork of the region's document that writes as the server's peer. */
export function serverFork(doc: LoroDoc): LoroDoc {
  const fork = doc.fork()

  fork.setPeerId(SERVER_PEER)

  return fork
}

/**
 * Sets and removes the fields of a change in a record of the fork, then commits; a value the
 * document cannot hold refuses the change, as a value, like any other refusal.
 */
export function commitChanges(
  schema: ReplicaSchema,
  fork: LoroDoc,
  entry: string,
  record: LoroMap,
  { table, set, unset }: Pick<FieldChanges, 'table' | 'set' | 'unset'>,
): Result<void, DataError> {
  return Result.fromThrowable(
    () => {
      for (const [field, value] of Object.entries(set)) {
        writeField(schema, table, record, field, value)
      }

      // A removal is written even of a field this copy lacks: it then wins over a device's
      // concurrent older set of the field, as a removal of a field it holds does.
      for (const field of unset ?? []) {
        record.delete(field)
      }

      fork.commit()
    },
    (cause) =>
      dataError(
        'data:WRITE_REJECTED',
        `${entry} cannot take the values: ${messageOf(cause)}`,
        cause,
      ),
  )()
}

/** The projection of a record the fork holds, as the log writes it into the record's table. */
export function projected(
  schema: ReplicaSchema,
  { table, id }: Pick<FieldChanges, 'table' | 'id'>,
  entry: string,
  record: LoroMap,
): ProjectedRow {
  return {
    table,
    key: id,
    entry,
    data: toColumns(schema, table, record.toJSON() as Record<string, unknown>),
  }
}

/**
 * The plan the log accepts for what the fork changed since the document: undefined when it
 * changed nothing (Loro makes no operation of a value a field holds already).
 */
export function planOf(
  doc: LoroDoc,
  fork: LoroDoc,
  upserts: readonly ProjectedRow[],
  deletes: readonly DeletedRow[],
): AcceptPlan | undefined {
  if (fork.version().compare(doc.version()) === 0) {
    return undefined
  }

  return {
    upserts,
    deletes,
    bytes: fork.export({ mode: 'update', from: doc.version() }),
    version: fork.version().encode(),
  }
}
