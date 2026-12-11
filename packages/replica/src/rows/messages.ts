/**
 * The messages of the row path, on the same `/sync` socket as the region path but in unions of
 * their own: the gateway and the device decode a row message first and hand it to the row side,
 * so the region path's messages, and every match over them, stay as they are. Every message
 * carries the tenant region, the generation of the membership it was sent under and the
 * subscription it belongs to, which the receiver checks again when it commits what it carries.
 */

import { err, ok, type Result } from 'neverthrow'

import { z } from '@workspace/zod'

import { bytes, membershipGeneration, type ProtocolError } from '../protocol'

import { stamp } from './stamps'

const region = z.string().min(1).max(200)

/** The id a device picks for each of its subscriptions, and for each command and unit it sends. */
const handle = z.string().min(1).max(64)

const table = z.string().min(1).max(100)

const rowId = z.string().min(1).max(200)

const field = z.string().min(1).max(100)

/** A plain value of a row as JSON carries it: a reference as `table:key`, a datetime as ISO text. */
export const rowValue = z.json()

export type RowValue = z.output<typeof rowValue>

/** A row's version, which only the server sets: 0 for a create the server has not taken yet. */
const version = z.int().nonnegative()

/**
 * Which form of a row a member receives: `writer`, with its stamps and documents, for one who may
 * change the row; `plain`, the plain columns alone, for one who may only read it.
 */
export const rowForm = z.enum(['plain', 'writer'])

/** Why the gateway refused a subscribe or a command. */
export const rowRefusalReason = z.enum([
  'forbidden',
  'invalid',
  'readonly-field',
  'foreign-owner',
  'unknown-row',
  'not-subscribed',
])

const envelope = { region, generation: membershipGeneration, sub: handle }

/**
 * One part of a message larger than a frame: its encoded bytes cut into slices of one frame each,
 * `index` of `count` within `unit`, put back together before the message is read.
 */
export const rowPart = z.object({
  type: z.literal('row-part'),
  ...envelope,
  unit: handle,
  index: z.int().nonnegative(),
  count: z.int().positive(),
  bytes,
})

/** What a device holds of a row: the base's version and form, never what is pending. */
const inventoryEntry = z.object({ table, id: rowId, version, form: rowForm })

/** A set of a scalar field: its value (null for none) and its stamp. */
const rowSet = z.object({ field, value: rowValue, stamp })

/** A change of a text field's own document: the Loro update and the version it was built on. */
const rowDocument = z.object({ field, update: bytes, base: bytes })

export const rowClientMessage = z.discriminatedUnion('type', [
  z.object({ type: z.literal('rows-subscribe'), ...envelope, inventory: z.array(inventoryEntry) }),
  z.object({
    type: z.literal('row-command'),
    ...envelope,
    cid: handle,
    table,
    op: z.enum(['create', 'update', 'delete']),
    id: rowId,
    /** The seed a create's id was minted from with its creator's identity. */
    seed: handle.optional(),
    sets: z.array(rowSet),
    documents: z.array(rowDocument),
  }),
  rowPart,
])

/** A row as a member receives it: its plain values and version, and in the writer form its stamps and documents. */
const rowUpsert = z.object({
  table,
  id: rowId,
  version,
  form: rowForm,
  values: z.record(field, rowValue),
  stamps: z.record(field, stamp).optional(),
  documents: z.record(field, bytes).optional(),
})

const rowRemoval = z.object({ table, id: rowId })

export const rowServerMessage = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('rows'),
    ...envelope,
    /** The unit this frame belongs to: a unit's frames are applied together once its last arrived. */
    unit: handle,
    last: z.boolean(),
    /** The last frame of a subscribe's answer: the device holds every row it may now. */
    complete: z.boolean(),
    upserts: z.array(rowUpsert),
    removals: z.array(rowRemoval),
  }),
  z.object({
    type: z.literal('row-ack'),
    ...envelope,
    cid: handle,
    outcome: z.enum(['written', 'deleted']),
  }),
  z.object({
    type: z.literal('row-refused'),
    ...envelope,
    /** The refused command; none for a refused or ended subscription. */
    cid: handle.optional(),
    reason: rowRefusalReason,
  }),
  rowPart,
])

export type RowClientMessage = z.output<typeof rowClientMessage>

export type RowServerMessage = z.output<typeof rowServerMessage>

export type RowPart = z.output<typeof rowPart>

export type RowsSubscribe = Extract<RowClientMessage, { readonly type: 'rows-subscribe' }>

export type RowCommand = Extract<RowClientMessage, { readonly type: 'row-command' }>

export type RowsFrame = Extract<RowServerMessage, { readonly type: 'rows' }>

export type RowUpsert = z.output<typeof rowUpsert>

export type RowRemoval = z.output<typeof rowRemoval>

export type RowForm = z.output<typeof rowForm>

export type RowRefusalReason = z.output<typeof rowRefusalReason>

type RowMessageSchema = typeof rowClientMessage | typeof rowServerMessage

export function encodeRowMessage(schema: typeof rowClientMessage, message: RowClientMessage): string
export function encodeRowMessage(schema: typeof rowServerMessage, message: RowServerMessage): string
export function encodeRowMessage(
  schema: RowMessageSchema,
  message: RowClientMessage | RowServerMessage,
): string {
  return JSON.stringify(z.encode(schema, message))
}

export function decodeRowMessage(
  schema: typeof rowClientMessage,
  text: string,
): Result<RowClientMessage, ProtocolError>
export function decodeRowMessage(
  schema: typeof rowServerMessage,
  text: string,
): Result<RowServerMessage, ProtocolError>
export function decodeRowMessage(
  schema: z.ZodType<RowClientMessage | RowServerMessage>,
  text: string,
): Result<RowClientMessage | RowServerMessage, ProtocolError> {
  let json: unknown

  try {
    json = JSON.parse(text)
  } catch {
    return err({ code: 'protocol', message: 'the message is not JSON' })
  }

  const parsed = schema.safeDecode(json)

  return parsed.success
    ? ok(parsed.data)
    : err({
        code: 'protocol',
        message: parsed.error.issues.map((issue) => issue.message).join('; '),
      })
}
