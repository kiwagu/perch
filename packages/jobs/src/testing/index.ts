/**
 * What specs of the jobs and of their workers write and read in a `job` table directly: rows as a
 * worker or a source would leave them, one job's row as JSON, the keys of a kind's jobs.
 */

import type { LocalDb } from '@workspace/data'
import type { JobId } from '@workspace/ids'

import jobKeysStatement from '../adapters/__fixtures__/job-keys.surql'
import jobRowStatement from '../adapters/__fixtures__/job-row.surql'
import insertRowsStatement from '../adapters/__fixtures__/job-rows-insert.surql'

/** A `job` row; a field left out takes the table's default or NONE. */
export interface JobRow {
  readonly id: JobId
  readonly kind: string
  readonly run_at: Date
  readonly status?: 'waiting' | 'running' | 'done' | 'gave-up'
  readonly payload?: Readonly<Record<string, unknown>>
  readonly key?: string
  readonly failures?: number
  readonly expiries?: number
  readonly generation?: string
  readonly lease_until?: Date
  readonly last_error?: string
  readonly finished_at?: Date
}

/** Inserts `rows` a hundred at a time, the batch the server takes fastest. */
export async function insertJobs(db: LocalDb, rows: readonly JobRow[]): Promise<void> {
  for (let start = 0; start < rows.length; start += 100) {
    await db.db.query(insertRowsStatement, { rows: rows.slice(start, start + 100) })
  }
}

/** One job's row as JSON, its datetimes as ISO strings, or `undefined` when there is none. */
export async function readJob(db: LocalDb, id: JobId): Promise<unknown> {
  const [found] = await db.db.query<[unknown]>(jobRowStatement, { id })

  return found === undefined ? undefined : JSON.parse(JSON.stringify(found))
}

/** The keys of every job of `kind`, sorted. */
export async function jobKeys(db: LocalDb, kind: string): Promise<readonly string[]> {
  const [keys] = await db.db.query<[string[]]>(jobKeysStatement, { kind })

  return [...keys].sort()
}
