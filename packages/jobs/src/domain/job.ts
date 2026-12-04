/**
 * The background jobs' vocabulary: what a job is made of, how it moves, and the numbers that bound
 * its attempts. A job is a row of the `job` table: a kind names the handler that runs it, its
 * payload is the kind's input, and its status moves `waiting` → `running` → `done` or `gave-up`,
 * back to `waiting` for a retry, a lost attempt or a recurring kind's next slot.
 */

import type { z } from '@workspace/zod'

export type JobStatus = 'waiting' | 'running' | 'done' | 'gave-up'

/** A job's input: a plain object its kind's schema checks. */
export type JobPayload = Readonly<Record<string, unknown>>

/**
 * A kind of job: its name, which the `job` row carries and a worker claims by, and the schema its
 * payload must meet, checked when a job of it is drafted and again when it runs. A kind's name is
 * its contract: a handler whose payload or checks change takes a new name.
 */
export interface JobKind<P extends JobPayload> {
  readonly name: string
  readonly payload: z.ZodType<P>
}

/** Why an attempt failed: a code only, and whether retrying could change anything. */
export interface JobFailure {
  readonly code: string
  readonly terminal: boolean
}

/** When a recurring kind's slots fall: every `everyMs` milliseconds, `offsetMs` past the epoch's. */
export interface RecurringSchedule {
  readonly everyMs: number
  readonly offsetMs: number
}

/** Where an ending leaves a job: waiting to run again, or finished. */
export type JobNext =
  | {
      readonly status: 'waiting'
      readonly runAt: Date
      readonly failures: number
      readonly expiries: number
      readonly lastError?: string
    }
  | {
      readonly status: 'done' | 'gave-up'
      readonly finishedAt: Date
      readonly failures: number
      readonly expiries: number
      readonly lastError?: string
    }

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS

/** The numbers that bound jobs and their attempts. */
export const JOB_LIMITS = {
  /** Failed attempts a job may have; the last one gives it up. */
  maxFailures: 6,
  /** The pause after each failure but the last: 1 min, 5 min, 30 min, 2 h, 2 h. */
  retryPausesMs: [MINUTE_MS, 5 * MINUTE_MS, 30 * MINUTE_MS, 2 * HOUR_MS, 2 * HOUR_MS],
  /** Lost attempts (expired leases) a job may have; the last one gives it up. */
  maxExpiries: 10,
  /** The pause after a lost attempt. */
  expiryPauseMs: MINUTE_MS,
  /** How long a claim holds a job: longer than the attempt's cut. */
  leaseMs: 2 * MINUTE_MS,
  /** When an attempt is cut and counted as failed. */
  cutMs: MINUTE_MS,
  /** How long after its cut an attempt that has not settled is abandoned. */
  hungMs: 2 * MINUTE_MS,
  /** Attempts one worker runs at once. */
  running: 4,
  /** Abandoned attempts one worker lets stay outstanding before it claims nothing more. */
  abandoned: 4,
  /** How often a worker looks for due jobs. */
  pollMs: 5_000,
  /** How long a worker that stops waits for its attempts. */
  shutdownWaitMs: 10_000,
  /** How long done and given-up jobs are kept. */
  retentionMs: 14 * DAY_MS,
  /** Finished jobs one purge statement deletes. */
  purgeBatch: 1_000,
  /** Purge statements one attempt runs per status before it lets the purge run again at once. */
  purgeBatchesPerAttempt: 20,
  /**
   * The longest a claim may take to answer for its jobs to start: an attempt cut at a minute must
   * still write its timeout well inside a lease of two. Jobs claimed later are left to their lease.
   */
  claimAnswerMs: 30_000,
  /** Lost attempts one poll takes back. */
  expiredBatch: 100,
  /** How often a worker whose database lacks its tables looks again. */
  schemaRetryMs: 5_000,
} as const

/** The jobs mechanism's own codes, logged and kept in `last_error`. */
export const JOB_CODES = {
  payloadInvalid: 'jobs:PAYLOAD_INVALID',
  schemaPending: 'jobs:SCHEMA_PENDING',
  attemptTimeout: 'jobs:ATTEMPT_TIMEOUT',
  attemptHung: 'jobs:ATTEMPT_HUNG',
  attemptThrew: 'jobs:ATTEMPT_THREW',
  leaseExpired: 'jobs:LEASE_EXPIRED',
  stalled: 'jobs:STALLED',
  /** A claim that answered too late for its jobs to start; they come back through their lease. */
  claimLate: 'jobs:CLAIM_LATE',
  /**
   * An attempt that stopped at its signal before a write. It is never written: the cut has written
   * the attempt's timeout already, and a stopping worker leaves the job to its lease.
   */
  aborted: 'jobs:ABORTED',
} as const
