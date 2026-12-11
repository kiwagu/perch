/**
 * How the row hub judges one command of a device on a row, once its id was checked against its
 * creator and its target read in the tenant's turn: in the order the row path fixes, the target
 * first (an absent, deleted or unreadable row is `unknown-row`, before anything the command
 * carries is looked at), then the peers it writes under, then its sets, then its documents, then
 * the member's authority. A set whose stamp is not greater than the stored one, and a document
 * update whose operations are all in, change nothing; a command that changes nothing needs only
 * the right to read the row.
 */

import { err, ok, type Result } from 'neverthrow'

import { type Ability, type Member, ownerKeyOf } from '@workspace/kernel'

import {
  fieldText,
  type RowCommand,
  type RowRefusalReason,
  type RowValue,
  type Stamp,
  stampOrder,
} from '../../rows'
import { fieldOf, type ReplicaSchema } from '../../schema'
import { SERVER_PEER } from '../server-peer'

import { type DocumentFork, forkDocument } from './document-fork'
import type { RowWrite, StoredRow } from './row-store.port'

export interface JudgeInput {
  /** The actor, as the directory holds its membership in the turn. */
  readonly member: Member
  readonly ability: Ability
  readonly schema: ReplicaSchema
  /** The row as stored; none when it is absent. */
  readonly stored: StoredRow | undefined
  /** Whether the row was deleted. */
  readonly tombstoned: boolean
  /** Whether the actor reads the stored row (`effectiveRead`). */
  readonly readable: boolean
  readonly command: RowCommand
}

/** What a command does: writes the row, deletes it, or changes nothing. */
export type Judgement =
  | { readonly kind: 'write'; readonly write: RowWrite }
  | { readonly kind: 'remove' }
  | { readonly kind: 'no-change' }

type RowSet = RowCommand['sets'][number]

const stampOf = (row: StoredRow | undefined, field: string): Stamp | undefined =>
  row !== undefined && Object.hasOwn(row.stamps, field) ? row.stamps[field] : undefined

export function judgeCommand(input: JudgeInput): Result<Judgement, RowRefusalReason> {
  const { command, stored, schema, member, ability } = input
  const rules = Object.hasOwn(schema, command.table) ? schema[command.table] : undefined
  const documentColumns = rules?.rows?.documents

  if (rules === undefined || documentColumns === undefined) {
    return err('invalid')
  }

  // The target. A create on its creator's existing id is judged as an update of that row.
  const creates = command.op === 'create' && stored === undefined

  if (creates ? input.tombstoned : stored === undefined || !input.readable) {
    return err('unknown-row')
  }

  if (command.op === 'delete') {
    if (command.sets.length > 0 || command.documents.length > 0) {
      return err('invalid')
    }

    return ability.can('delete', command.table, stored?.values)
      ? ok({ kind: 'remove' })
      : err('forbidden')
  }

  const forks = command.documents.map((document) => ({
    field: document.field,
    fork: Object.hasOwn(documentColumns, document.field)
      ? forkDocument(stored?.documents[document.field], document.update)
      : undefined,
  }))

  // The peers.
  const peers = [
    ...command.sets.map(({ stamp }) => stamp.peer),
    ...forks.flatMap(({ fork }) => fork?.peers ?? []),
  ]

  if (peers.includes(SERVER_PEER)) {
    return err('forbidden')
  }

  // The sets.
  const sets = newerSets(input, creates)

  if (sets.isErr()) {
    return err(sets.error)
  }

  // The documents.
  const fields = new Set(forks.map(({ field }) => field))
  const sound = (fork: DocumentFork | undefined): fork is DocumentFork => fork?.sound === true

  if (fields.size < forks.length || !forks.every(({ fork }) => sound(fork))) {
    return err('invalid')
  }

  const changed = forks.flatMap(({ field, fork }) =>
    sound(fork) && fork.changed ? [{ field, fork }] : [],
  )

  if (!creates && sets.value.length === 0 && changed.length === 0) {
    return ok({ kind: 'no-change' })
  }

  const values: Record<string, RowValue> = {
    ...Object.fromEntries(sets.value.map(({ field, value }) => [field, value])),
    ...Object.fromEntries(
      changed.map(({ field, fork }) => [field, fieldText(fork.doc).toString()]),
    ),
  }

  // The authority, on the row as stored; a create's, on the row as it will be.
  const allowed = creates
    ? ability.can('create', command.table, values)
    : ability.can('update', command.table, stored?.values)

  if (!allowed) {
    return err('forbidden')
  }

  return ok({
    kind: 'write',
    write: {
      table: command.table,
      id: command.id,
      identity: member.id,
      create: creates,
      values,
      stamps: {
        ...stored?.stamps,
        ...Object.fromEntries(sets.value.map(({ field, stamp }) => [field, stamp])),
      },
      documents: Object.fromEntries(
        changed.map(({ field, fork }) => [field, fork.doc.export({ mode: 'snapshot' })]),
      ),
      peers: [
        ...new Set([
          ...sets.value.map(({ stamp }) => stamp.peer),
          ...changed.flatMap(({ fork }) => fork.peers),
        ]),
      ],
    },
  })
}

/**
 * The sets of the command whose stamps are greater than the stored ones; the others are
 * replays and change nothing. Of those, a set of a field the table lacks, of a mechanism column
 * or of a text field (changed by its document alone) is `invalid`; of a readonly field or of the
 * owner once the row exists `readonly-field`; of an owner other than the actor on a create
 * `foreign-owner`.
 */
function newerSets(
  input: JudgeInput,
  creates: boolean,
): Result<readonly RowSet[], RowRefusalReason> {
  const { command, stored, schema, member } = input
  const rules = schema[command.table]
  const newer: RowSet[] = []
  const fields = new Set<string>()

  for (const set of command.sets) {
    if (fields.has(set.field)) {
      return err('invalid')
    }

    fields.add(set.field)

    if (stampOrder(set.stamp, stampOf(stored, set.field)) <= 0) {
      continue
    }

    const field = fieldOf(schema, command.table, set.field)
    const documented = Object.hasOwn(rules?.rows?.documents ?? {}, set.field)

    if (field === undefined || documented) {
      return err('invalid')
    }

    if (!creates && (field.readonly === true || set.field === rules?.owner)) {
      return err('readonly-field')
    }

    if (creates && set.field === rules?.owner && ownerKeyOf(set.value) !== member.id) {
      return err('foreign-owner')
    }

    newer.push(set)
  }

  return ok(newer)
}
