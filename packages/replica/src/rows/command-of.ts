/**
 * A compiled command turned into a command on the row path, on the device that writes it: each
 * scalar field it sets becomes a set stamped one past every stamp the device knows for that field
 * (in the row's base and in its pending commands), under the tab's own peer; each text field it
 * writes becomes an update of that field's document, built on the device's local document (the
 * base's with the pending operations) and written under the peer the tab holds for that
 * document. Nothing here names a table or a field: everything comes from the replica metadata.
 */

import { LoroDoc } from 'loro-crdt'
import { err, ok, type Result } from 'neverthrow'

import {
  type Command,
  type CommandMeta,
  type DataError,
  dataError,
  recordTableOf,
} from '@workspace/data'
import { type ChangeSpec, resolveValue } from '@workspace/kernel'

import { documentValue } from '../field-values'
import { fieldOf, type ReplicaSchema } from '../schema'

import { fieldText } from './field-document'
import { rowValue } from './messages'
import type { LocalRow, OutboxEntry, RowDocumentChange, RowSet } from './row-local-store.port'
import { nextStamp, type Stamp } from './stamps'
import { mergeView } from './view-merge'

/** The peers a tab writes under: one for its stamps, one per document it opened. */
export interface RowPeers {
  readonly stamp: string
  documentOf(table: string, id: string, field: string): string
}

export interface RowCommandInput<Params> {
  readonly command: Command<Params>
  readonly params: Params
  readonly meta: CommandMeta
  readonly schema: ReplicaSchema
  /** What the device holds of the row the command names. */
  readonly local: LocalRow
  readonly peers: RowPeers
  readonly now?: () => Date
}

const reject = (message: string): DataError => dataError('data:WRITE_REJECTED', message)

/** The table and the row id a command names, when it names one row of one table delivered by rows. */
export function rowTargetOf<Params>(
  command: Command<Params>,
  params: Params,
  schema: ReplicaSchema,
): Result<{ readonly table: string; readonly id: string }, DataError> {
  const records = [...new Set(command.ops.map(({ record }) => record))]
  const [table] = command.tables
  const [record] = records

  if (records.length !== 1 || command.tables.length !== 1 || table === undefined || !record) {
    return err(reject(`${command.id} touches more than one row`))
  }

  if (schema[table]?.rows === undefined) {
    return err(reject(`${command.id}: ${table} is not delivered by rows`))
  }

  const declared = command.params.find(({ name }) => name === record)
  const value = (params as Readonly<Record<string, unknown>>)[record]

  if (declared === undefined || recordTableOf(declared.type) !== table) {
    return err(reject(`${command.id}: $${record} is not a record of ${table}`))
  }

  if (typeof value !== 'string' || value === '') {
    return err(reject(`${command.id}: $${record} must be a record id`))
  }

  return ok({ table, id: value.startsWith(`${table}:`) ? value.slice(table.length + 1) : value })
}

export function toRowCommand<Params>(
  input: RowCommandInput<Params>,
): Result<OutboxEntry, DataError> {
  const { command, schema, local, peers, meta } = input
  const params = (input.params ?? {}) as Readonly<Record<string, unknown>>
  const now = input.now ?? (() => new Date())
  const target = rowTargetOf(command, input.params, schema)

  if (target.isErr()) {
    return err(target.error)
  }

  const { table, id } = target.value
  const documented = schema[table]?.rows?.documents ?? {}
  const creates = command.ops.some(({ op }) => op === 'create')
  const deletes = command.ops.some(({ op }) => op === 'delete')
  const exists = local.base !== undefined || local.pending.some(({ op }) => op === 'create')
  const gone = local.pending.some(({ op }) => op === 'delete')

  if (creates && (meta.seed === undefined || meta.seed === '')) {
    return err(reject(`${command.id}: a create on ${table} needs the seed of its id`))
  }

  if (!creates && (!exists || gone)) {
    return err(reject(`${command.id}: ${table}:${id} does not exist`))
  }

  if (deletes) {
    return command.ops.length === 1
      ? ok({ cid: crypto.randomUUID(), table, id, op: 'delete', sets: [], documents: [] })
      : err(reject(`${command.id} deletes ${table}:${id} along with other changes`))
  }

  // A row held in the reader's form has neither documents nor stamps: an edit built on it would
  // rewrite a text from nothing, which the merge would add to the stored one. It waits for the
  // writer's form, which a member whose role now writes the row receives on its subscription.
  if (!creates && local.base !== undefined && local.base.form !== 'writer') {
    return err(reject(`${command.id}: ${table}:${id} is not held in the writer's form yet`))
  }

  const view = creates ? undefined : mergeView(table, id, local.base, local.pending)
  const sets = new Map<string, RowSet>()
  const documents = new Map<string, RowDocumentChange>()

  const write = (field: string, value: unknown): Result<void, DataError> => {
    if (fieldOf(schema, table, field) === undefined) {
      return err(reject(`${command.id}: ${table} has no field ${field}`))
    }

    if (Object.hasOwn(documented, field)) {
      const peer = peers.documentOf(table, id, field)

      documents.set(field, {
        field,
        ...documentChange(view?.documents?.[field], String(value ?? ''), peer),
      })

      return ok(undefined)
    }

    const json = rowValue.safeParse(
      value === undefined ? null : documentValue(schema, table, field, value),
    )

    if (!json.success) {
      return err(reject(`${command.id}: ${table}.${field} is not plain data`))
    }

    sets.set(field, {
      field,
      value: json.data,
      stamp: nextStamp(knownStamps(local, field), peers.stamp),
    })

    return ok(undefined)
  }

  for (const op of command.ops) {
    const written = applyOp(op, params, now, write)

    if (written.isErr()) {
      return err(reject(`${command.id}: ${written.error}`))
    }
  }

  return ok({
    cid: crypto.randomUUID(),
    table,
    id,
    op: creates ? 'create' : 'update',
    ...(creates ? { seed: meta.seed } : {}),
    sets: [...sets.values()],
    documents: [...documents.values()],
  })
}

/** Runs one compiled operation through `write`; answers why it cannot be when it cannot. */
function applyOp(
  op: ChangeSpec,
  params: Readonly<Record<string, unknown>>,
  now: () => Date,
  write: (field: string, value: unknown) => Result<void, DataError>,
): Result<void, string> {
  const value = (ref: Parameters<typeof resolveValue>[0]) => resolveValue(ref, params, now)
  const done = (result: Result<void, DataError>) => result.mapErr(({ message }) => message)

  switch (op.op) {
    case 'create':
      return Object.entries(op.fields).reduce<Result<void, string>>(
        (result, [field, ref]) => result.andThen(() => done(write(field, value(ref)))),
        ok(undefined),
      )
    case 'set':
    case 'text.update':
      return done(write(op.field, value(op.value)))
    case 'unset':
      return done(write(op.field, undefined))
    case 'delete':
      return ok(undefined)
    default:
      return err(`${op.op} is not a change of a row`)
  }
}

/** The stamps the device knows for `field`: the base's and its pending sets'. */
function knownStamps(local: LocalRow, field: string): Stamp[] {
  const stamps = local.base?.stamps
  const based = stamps !== undefined && Object.hasOwn(stamps, field) ? [stamps[field]] : []

  return [
    ...based.flatMap((stamp) => (stamp === undefined ? [] : [stamp])),
    ...local.pending.flatMap(({ sets }) =>
      sets.flatMap((set) => (set.field === field ? [set.stamp] : [])),
    ),
  ]
}

/**
 * The change that makes a field's document `local` (none: a new one) read `text`, written under
 * `peer`: the update and the version it was built on.
 */
function documentChange(
  local: Uint8Array | undefined,
  text: string,
  peer: string,
): Omit<RowDocumentChange, 'field'> {
  const doc = local === undefined ? new LoroDoc() : LoroDoc.fromSnapshot(local)
  const base = doc.version()

  doc.setPeerId(peer as `${number}`)
  fieldText(doc).update(text)
  doc.commit()

  return {
    update: Uint8Array.from(doc.export({ mode: 'update', from: base })),
    base: Uint8Array.from(base.encode()),
  }
}
