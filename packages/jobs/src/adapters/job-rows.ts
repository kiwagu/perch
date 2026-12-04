import { err, ok, type Result } from 'neverthrow'

import { type DataError, dataError } from '@workspace/data'
import { idSchemas } from '@workspace/ids'
import { z } from '@workspace/zod'

import type { ClaimedJob, ExpiredJob } from '../application/job-store.port'

/** Every field of `job` the store reads or writes: the table is there when it has them all. */
export const JOB_FIELDS = [
  'kind',
  'payload',
  'key',
  'status',
  'run_at',
  'failures',
  'expiries',
  'generation',
  'lease_until',
  'last_error',
  'created_at',
  'finished_at',
] as const

const jobRow = z.object({
  id: idSchemas.job.schema,
  kind: z.string(),
  generation: z.string(),
  failures: z.number().int(),
  expiries: z.number().int(),
})

const claimedRow = jobRow.extend({ payload: z.unknown() })

const tableInfo = z.object({ fields: z.record(z.string(), z.unknown()) })

/**
 * A row that does not read as a job: the store's own statements return these columns, so this is a
 * broken schema. No value of the row is kept, its payload being the kind's input.
 */
const unreadable = (what: string): DataError =>
  dataError('data:QUERY_FAILED', `a ${what} of the job table did not read as one`)

/** The jobs a claim returned. */
export function toClaimedJobs(rows: unknown): Result<readonly ClaimedJob[], DataError> {
  const parsed = z.array(claimedRow).safeParse(rows)

  return parsed.success
    ? ok(parsed.data.map((row) => ({ ...row, payload: row.payload })))
    : err(unreadable('claimed job'))
}

/** The running jobs whose lease passed. */
export function toExpiredJobs(rows: unknown): Result<readonly ExpiredJob[], DataError> {
  const parsed = z.array(claimedRow).safeParse(rows)

  return parsed.success
    ? ok(parsed.data.map((row) => ({ ...row, payload: row.payload })))
    : err(unreadable('expired job'))
}

/** Whether `INFO FOR TABLE job` shows every field the store reads and writes. */
export function holdsJobFields(info: unknown): Result<boolean, DataError> {
  const parsed = tableInfo.safeParse(info)

  return parsed.success
    ? ok(JOB_FIELDS.every((field) => Object.hasOwn(parsed.data.fields, field)))
    : err(unreadable('description'))
}
