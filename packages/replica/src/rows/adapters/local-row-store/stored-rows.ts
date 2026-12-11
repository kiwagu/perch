/**
 * The rows of a device's tenant database as its statements answer them, read: a command of the
 * outbox, a row's base, an entry of the inventory. A shape the store does not know fails the read.
 */

import { err, ok, type Result } from 'neverthrow'

import { type DataError, dataError } from '@workspace/data'
import { z } from '@workspace/zod'

import { bytesOf } from '../../driver-bytes'
import { rowForm, rowValue } from '../../messages'
import type { BaseRow, OutboxEntry } from '../../row-local-store.port'
import { stamp } from '../../stamps'

const bytes = z.unknown().transform((value, context) => {
  const found = bytesOf(value)

  if (found === undefined) {
    context.addIssue({ code: 'custom', message: 'not bytes' })

    return z.NEVER
  }

  return found
})

export const storedEntry = z.object({
  cid: z.string(),
  table: z.string(),
  id: z.string(),
  op: z.enum(['create', 'update', 'delete']),
  seed: z.string().optional(),
  sets: z.array(z.object({ field: z.string(), value: rowValue, stamp })),
  documents: z.array(z.object({ field: z.string(), update: bytes, base: bytes })),
})

export const storedBase = z.object({
  table: z.string(),
  row: z.string(),
  version: z.int(),
  form: rowForm,
  values: z.record(z.string(), rowValue),
  stamps: z.record(z.string(), stamp).optional(),
  documents: z.record(z.string(), bytes).optional(),
})

export const inventoryRow = z.object({
  table: z.string(),
  row: z.string(),
  version: z.int(),
  form: rowForm,
})

/** What the device's database holds of one row, as the read statement answers it. */
export interface StoredLocalRow {
  readonly base?: unknown
  readonly pending: ReadonlyArray<{ readonly entry: unknown }>
}

/** `value` read by `schema`, or the error of a store whose rows have another shape. */
export function parsed<T>(schema: z.ZodType<T>, value: unknown): Result<T, DataError> {
  const result = schema.safeParse(value)

  return result.success
    ? ok(result.data)
    : err(
        dataError(
          'data:QUERY_FAILED',
          `the rows of this device have an unknown shape: ${result.error.message}`,
        ),
      )
}

/** A stored command as the outbox holds it, its optional seed left out when it has none. */
export function entryOf({ seed, ...entry }: z.output<typeof storedEntry>): OutboxEntry {
  return seed === undefined ? entry : { ...entry, seed }
}

/** A stored base as a row's base, its optional parts left out when it has none. */
export function baseOf({ row, stamps, documents, ...base }: z.output<typeof storedBase>): BaseRow {
  return {
    ...base,
    id: row,
    ...(stamps === undefined ? {} : { stamps }),
    ...(documents === undefined ? {} : { documents }),
  }
}
