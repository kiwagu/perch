import { okAsync, ResultAsync } from 'neverthrow'

import { type DataError, dataError, type LocalDb } from '@workspace/data'

import type { ClaimedJob, ExpiredJob, JobEnding, JobStore } from '../application/job-store.port'
import type { JobDraft } from '../domain/job-draft.rule'

import { holdsJobFields, toClaimedJobs, toExpiredJobs } from './job-rows'
import claimStatement from './surql/job-claim.surql'
import endStatement from './surql/job-end.surql'
import expiredStatement from './surql/job-expired.surql'
import purgeStatement from './surql/job-purge.surql'
import seedStatement from './surql/job-seed.surql'
import tableStatement from './surql/job-table.surql'

/** The text an ending's transaction throws when its attempt no longer holds the job. */
const FENCED = 'jobs:FENCED'

/** A draft as the statements insert it; a draft without a key leaves the key out. */
const draftRow = (draft: JobDraft) => ({
  id: draft.id,
  kind: draft.kind,
  payload: draft.payload,
  run_at: draft.runAt,
  ...(draft.key === undefined ? {} : { key: draft.key }),
})

const failed =
  (message: string) =>
  (cause: unknown): DataError =>
    dataError('data:QUERY_FAILED', message, cause)

/** Whether `cause` is the fence of `job-end.surql`, which the server reports by its thrown text. */
const isFenced = (cause: unknown): boolean =>
  cause instanceof Error && cause.message.endsWith(FENCED)

/**
 * The jobs in the `job` table of the database `db` holds, through the store's own statements. A
 * claim, an ending and a seed that conflict with another connection's write are retried whole, as
 * the server allows; each is one statement or one transaction. Nothing here logs, and no error
 * carries a payload.
 */
export class SurrealJobStore implements JobStore {
  readonly #db: LocalDb

  constructor(options: { readonly db: LocalDb }) {
    this.#db = options.db
  }

  claim(input: {
    readonly kinds: readonly string[]
    readonly limit: number
    readonly now: Date
    readonly leaseUntil: Date
  }): ResultAsync<readonly ClaimedJob[], DataError> {
    return ResultAsync.fromPromise(
      this.#db.db
        .query<[unknown]>(claimStatement, {
          kinds: input.kinds,
          limit: input.limit,
          now: input.now,
          lease_until: input.leaseUntil,
        })
        .retry(),
      failed('could not claim jobs'),
    ).andThen(([rows]) => toClaimedJobs(rows))
  }

  expired(input: {
    readonly kinds: readonly string[]
    readonly now: Date
    readonly limit: number
  }): ResultAsync<readonly ExpiredJob[], DataError> {
    return ResultAsync.fromPromise(
      this.#db.db.query<[unknown]>(expiredStatement, {
        kinds: input.kinds,
        now: input.now,
        limit: input.limit,
      }),
      failed('could not read the lost jobs'),
    ).andThen(([rows]) => toExpiredJobs(rows))
  }

  end(ending: JobEnding): ResultAsync<'ended' | 'fenced', DataError> {
    const { next } = ending
    const ended = this.#db.db
      .query(endStatement, {
        id: ending.id,
        generation: ending.generation,
        status: next.status,
        run_at: next.status === 'waiting' ? next.runAt : undefined,
        finished_at: next.status === 'waiting' ? undefined : next.finishedAt,
        failures: next.failures,
        expiries: next.expiries,
        last_error: next.lastError,
        payload: ending.payload,
        children: ending.children.map(draftRow),
      })
      .retry()

    return ResultAsync.fromPromise(
      ended.then(
        () => 'ended' as const,
        (cause: unknown) => {
          if (isFenced(cause)) {
            return 'fenced' as const
          }

          throw cause
        },
      ),
      failed(`could not end job ${ending.id}`),
    )
  }

  seed(drafts: readonly JobDraft[]): ResultAsync<void, DataError> {
    if (drafts.length === 0) {
      return okAsync(undefined)
    }

    return ResultAsync.fromPromise(
      this.#db.db.query(seedStatement, { drafts: drafts.map(draftRow) }).retry(),
      failed('could not seed the recurring jobs'),
    ).map(() => undefined)
  }

  purge(input: {
    readonly status: 'done' | 'gave-up'
    readonly before: Date
    readonly limit: number
  }): ResultAsync<number, DataError> {
    return ResultAsync.fromPromise(
      this.#db.db.query<[unknown, unknown, number]>(purgeStatement, {
        status: input.status,
        before: input.before,
        limit: input.limit,
      }),
      failed(`could not purge the ${input.status} jobs`),
    ).map(([, , count]) => count)
  }

  tablePresent(): ResultAsync<boolean, DataError> {
    return ResultAsync.fromPromise(
      this.#db.db.query<[unknown]>(tableStatement),
      failed('could not read the job table'),
    ).andThen(([info]) => holdsJobFields(info))
  }
}
