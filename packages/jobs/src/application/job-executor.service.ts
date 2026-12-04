import { okAsync, type ResultAsync } from 'neverthrow'

import type { DataError } from '@workspace/data'
import type { Logger } from '@workspace/logger'
import type { Clock } from '@workspace/replica'

import { afterExpiry } from '../domain/expiry-outcome.rule'
import { afterFailure } from '../domain/failure-outcome.rule'
import {
  JOB_CODES,
  JOB_LIMITS,
  type JobFailure,
  type JobNext,
  type JobPayload,
} from '../domain/job'
import type { JobDraft } from '../domain/job-draft.rule'
import { jobIdFromKey } from '../domain/job-id.rule'
import { rearmRecurring } from '../domain/recurring-rearm.rule'
import { nextSlot } from '../domain/recurring-slot.rule'

import { JobAgainNotRecurringException } from './job-again-not-recurring.exception'
import type { JobDone, RegisteredJobHandler } from './job-handler'
import type { JobHandlers } from './job-handlers'
import type { ClaimedJob, JobStore } from './job-store.port'

/** How an attempt came out: done, with what it hands back, or failed with its code. */
export type AttemptOutcome =
  | { readonly kind: 'done'; readonly done: JobDone<JobPayload> }
  | { readonly kind: 'failed'; readonly failure: JobFailure }

export interface JobExecutorOptions {
  readonly store: JobStore
  readonly handlers: JobHandlers
  readonly clock: Clock
  readonly log: Logger
}

/** The payload without the fields that carry a token, or nothing to write when it has none. */
function withoutTokens(payload: unknown, tokens: readonly string[]): JobPayload | undefined {
  if (tokens.length === 0 || typeof payload !== 'object' || payload === null) {
    return undefined
  }

  return Object.fromEntries(Object.entries(payload).filter(([field]) => !tokens.includes(field)))
}

/**
 * The jobs a worker runs, step by step: it seeds the recurring kinds' rows, takes back lost
 * attempts, claims due jobs of its kinds, runs an attempt with its handler and ends the job under
 * the attempt's generation, with the next state the domain's rules give. Each step is one call; the
 * worker's loop decides when each runs. Logs carry the kind, the job's id and the code, never the
 * payload.
 */
export class JobExecutor {
  readonly #store: JobStore
  readonly #handlers: JobHandlers
  readonly #clock: Clock
  readonly #log: Logger

  constructor(options: JobExecutorOptions) {
    this.#store = options.store
    this.#handlers = options.handlers
    this.#clock = options.clock
    this.#log = options.log
  }

  /** The kinds this executor claims. */
  kinds(): readonly string[] {
    return this.#handlers.kinds()
  }

  /** Inserts each recurring kind's one row, due at its next slot, unless it exists. */
  seed(): ResultAsync<void, DataError> {
    const now = new Date(this.#clock.now())
    const drafts = this.#handlers.recurring().flatMap((handler): readonly JobDraft[] => {
      const key = `recurring:${handler.kind}`

      return handler.recurring === undefined
        ? []
        : [
            {
              id: jobIdFromKey(key),
              kind: handler.kind,
              payload: {},
              runAt: nextSlot(handler.recurring, now),
              key,
            },
          ]
    })

    return this.#store.seed(drafts)
  }

  /**
   * Takes back the jobs of this executor's kinds whose lease passed: each counts one lost attempt
   * and waits a minute, or gives up on its last; answers how many it took back.
   */
  recover(): ResultAsync<number, DataError> {
    const now = new Date(this.#clock.now())

    return this.#store
      .expired({ kinds: this.kinds(), now, limit: JOB_LIMITS.expiredBatch })
      .andThen((jobs) =>
        jobs.reduce<ResultAsync<number, DataError>>(
          (taken, job) =>
            taken.andThen((count) =>
              this.#finish(job, afterExpiry({ ...job, now }), now, {}).map(
                (ended) => count + (ended === 'ended' ? 1 : 0),
              ),
            ),
          okAsync(0),
        ),
      )
  }

  /**
   * Claims up to `limit` due jobs of this executor's kinds, each held for the lease. A claim that
   * answers more than 30 s after it was sent (a connection that dropped and came back in between)
   * hands out nothing: its jobs might not finish an attempt inside their lease, so they are left
   * to it and come back as lost attempts.
   */
  claim(limit: number): ResultAsync<readonly ClaimedJob[], DataError> {
    if (limit <= 0) {
      return okAsync([])
    }

    const sent = this.#clock.now()

    return this.#store
      .claim({
        kinds: this.kinds(),
        limit,
        now: new Date(sent),
        leaseUntil: new Date(sent + JOB_LIMITS.leaseMs),
      })
      .map((jobs) => {
        if (jobs.length === 0 || this.#clock.now() - sent <= JOB_LIMITS.claimAnswerMs) {
          return jobs
        }

        this.#log.warn(
          { code: JOB_CODES.claimLate, jobs: jobs.length, ms: this.#clock.now() - sent },
          'a claim answered too late: its jobs are left to their leases',
        )

        return []
      })
  }

  /**
   * Runs one attempt of `job` with its kind's handler. It never rejects: a handler that throws, or
   * whose answer rejects, comes out failed with `jobs:ATTEMPT_THREW`.
   */
  async attempt(job: ClaimedJob, signal: AbortSignal): Promise<AttemptOutcome> {
    const handler = this.#handlers.get(job.kind)
    const threw = (error: unknown): AttemptOutcome => {
      this.#log.error(
        {
          kind: job.kind,
          job: job.id,
          code: JOB_CODES.attemptThrew,
          error: error instanceof Error ? error.name : typeof error,
        },
        'job attempt threw',
      )

      return { kind: 'failed', failure: { code: JOB_CODES.attemptThrew, terminal: false } }
    }

    if (handler === undefined) {
      return threw(new TypeError(`no handler of ${job.kind}`))
    }

    try {
      const answered = await handler.run(job.payload, {
        signal,
        job: { id: job.id, failures: job.failures, expiries: job.expiries },
      })

      return answered.match<AttemptOutcome>(
        (done) => ({ kind: 'done', done }),
        (failure) => ({ kind: 'failed', failure }),
      )
    } catch (error) {
      return threw(error)
    }
  }

  /**
   * Ends `job` with its attempt's outcome, under the attempt's generation: done, or the failure
   * schedule's next state; a recurring kind re-armed for its next slot; a finished job's token
   * fields cleared; the children inserted with it. `fenced` when the attempt no longer holds it.
   */
  end(job: ClaimedJob, outcome: AttemptOutcome): ResultAsync<'ended' | 'fenced', DataError> {
    const now = new Date(this.#clock.now())

    if (outcome.kind === 'failed') {
      return this.#finish(job, afterFailure({ ...job, failure: outcome.failure, now }), now, {})
    }

    const { done } = outcome

    if (done.again === true && this.#handlers.get(job.kind)?.recurring === undefined) {
      throw new JobAgainNotRecurringException(job.kind)
    }

    return this.#finish(
      job,
      { status: 'done', finishedAt: now, failures: job.failures, expiries: job.expiries },
      now,
      done,
    )
  }

  /** Writes `settled`, re-armed for a recurring kind, with the payload and children of `done`. */
  #finish(
    job: ClaimedJob,
    settled: JobNext,
    now: Date,
    done: JobDone<JobPayload>,
  ): ResultAsync<'ended' | 'fenced', DataError> {
    const handler: RegisteredJobHandler | undefined = this.#handlers.get(job.kind)
    const schedule = handler?.recurring
    const next =
      schedule === undefined
        ? settled
        : rearmRecurring(settled, { schedule, now, again: done.again === true })
    const cleared =
      next.status === 'waiting'
        ? undefined
        : withoutTokens(done.payload ?? job.payload, handler?.tokens ?? [])
    const payload = cleared ?? done.payload

    this.#report(job, settled)

    return this.#store.end({
      id: job.id,
      generation: job.generation,
      next,
      ...(payload === undefined ? {} : { payload }),
      children: done.children ?? [],
    })
  }

  /** Logs a failure or a give-up by kind, job and code. */
  #report(job: ClaimedJob, settled: JobNext): void {
    const fields = { kind: job.kind, job: job.id, code: settled.lastError }

    if (settled.status === 'gave-up') {
      this.#log.warn(
        { ...fields, failures: settled.failures, expiries: settled.expiries },
        'job gave up',
      )
    } else if (settled.status === 'waiting') {
      this.#log.info(
        { ...fields, failures: settled.failures, expiries: settled.expiries },
        'job will retry',
      )
    }
  }
}
