import { err, ok, type Result, ResultAsync } from 'neverthrow'

import {
  JOB_CODES,
  JOB_LIMITS,
  type JobDone,
  type JobFailure,
  type JobHandler,
  type JobKind,
  type JobStore,
  type RecurringSchedule,
} from '@workspace/jobs'
import type { Clock } from '@workspace/replica'
import { z } from '@workspace/zod'

const purgePayload = z.object({}).strict()

type PurgePayload = z.output<typeof purgePayload>

/** The purge of finished jobs: it carries no input. */
export const JOBS_PURGE: JobKind<PurgePayload> = { name: 'jobs.purge', payload: purgePayload }

/** Daily, at 03:00 UTC. */
const DAILY_AT_THREE: RecurringSchedule = { everyMs: 86_400_000, offsetMs: 3 * 3_600_000 }

/** Whether a status's backlog was purged whole, or batches remain past this attempt's share. */
type Purged = 'drained' | 'more'

/**
 * Deletes the jobs of `status` that finished before `before`, a thousand at a time, checking the
 * signal before each batch, at most twenty batches.
 */
async function purgeStatus(
  store: JobStore,
  status: 'done' | 'gave-up',
  before: Date,
  signal: AbortSignal,
): Promise<Result<Purged, JobFailure>> {
  for (let batch = 0; batch < JOB_LIMITS.purgeBatchesPerAttempt; batch += 1) {
    if (signal.aborted) {
      return err({ code: JOB_CODES.aborted, terminal: false })
    }

    const deleted = await store.purge({ status, before, limit: JOB_LIMITS.purgeBatch })

    if (deleted.isErr()) {
      return err({ code: deleted.error.code, terminal: false })
    }

    if (deleted.value < JOB_LIMITS.purgeBatch) {
      return ok('drained')
    }
  }

  return ok('more')
}

/**
 * The daily purge, the jobs mechanism's first recurring kind: it deletes the done and given-up
 * jobs that finished more than fourteen days ago, through the finish-time index, in batches of a
 * thousand. One attempt deletes at most twenty batches per status; past them it runs again at once,
 * so a large backlog drains over several short attempts. A recurring row never finishes, so it is
 * never purged.
 */
export function jobsPurge(options: {
  readonly store: JobStore
  readonly clock: Clock
}): JobHandler<PurgePayload> {
  return {
    kind: JOBS_PURGE,
    recurring: DAILY_AT_THREE,
    run: (_payload, { signal }) => {
      const before = new Date(options.clock.now() - JOB_LIMITS.retentionMs)
      const purged = async (): Promise<Result<JobDone<PurgePayload>, JobFailure>> => {
        const done = await purgeStatus(options.store, 'done', before, signal)

        if (done.isErr()) {
          return err(done.error)
        }

        const gaveUp = await purgeStatus(options.store, 'gave-up', before, signal)

        return gaveUp.map((left) =>
          done.value === 'more' || left === 'more' ? { again: true } : {},
        )
      }

      return new ResultAsync(purged())
    },
  }
}
