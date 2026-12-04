import type { ResultAsync } from 'neverthrow'

import type { DataError } from '@workspace/data'
import type { JobId } from '@workspace/ids'

import type { JobNext, JobPayload } from '../domain/job'
import type { JobDraft } from '../domain/job-draft.rule'

/** A job a claim took: the attempt that holds it ends it under `generation`. */
export interface ClaimedJob {
  readonly id: JobId
  readonly kind: string
  readonly payload: unknown
  readonly generation: string
  readonly failures: number
  readonly expiries: number
}

/** A running job whose lease passed with nothing recorded: its attempt was lost. */
export interface ExpiredJob {
  readonly id: JobId
  readonly kind: string
  readonly generation: string
  readonly failures: number
  readonly expiries: number
}

/**
 * How an attempt ends its job, all at once: the job's next state, its payload replaced when given,
 * and the children it makes, each inserted unless its key's row exists.
 */
export interface JobEnding {
  readonly id: JobId
  readonly generation: string
  readonly next: JobNext
  readonly payload?: JobPayload
  readonly children: readonly JobDraft[]
}

/** Where the jobs live. */
export interface JobStore {
  /**
   * Takes up to `limit` waiting jobs of `kinds` that are due at `now`, the earliest due first, and
   * holds each until `leaseUntil` under a new generation of its own.
   */
  claim(input: {
    readonly kinds: readonly string[]
    readonly limit: number
    readonly now: Date
    readonly leaseUntil: Date
  }): ResultAsync<readonly ClaimedJob[], DataError>
  /** Up to `limit` running jobs whose lease passed by `now`. */
  expired(input: {
    readonly now: Date
    readonly limit: number
  }): ResultAsync<readonly ExpiredJob[], DataError>
  /**
   * Ends an attempt in one transaction, only while its job is running under the attempt's
   * generation: `fenced` when another attempt or nothing holds it, which changes nothing.
   */
  end(ending: JobEnding): ResultAsync<'ended' | 'fenced', DataError>
  /** Inserts each draft unless a row with its id exists. */
  seed(drafts: readonly JobDraft[]): ResultAsync<void, DataError>
  /** Deletes up to `limit` jobs of `status` that finished before `before`; how many it deleted. */
  purge(input: {
    readonly status: 'done' | 'gave-up'
    readonly before: Date
    readonly limit: number
  }): ResultAsync<number, DataError>
  /** Whether the database holds the `job` table with every field the store reads and writes. */
  tablePresent(): ResultAsync<boolean, DataError>
}
