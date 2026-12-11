import type { ResultAsync } from 'neverthrow'

import type { LocalDb } from '@workspace/data'
import { jobDraft } from '@workspace/jobs'
import { jobDraftRow } from '@workspace/jobs/adapters'
import { SEND_EMAIL, type SendEmailPayload } from '@workspace/notifications'
import type { Clock } from '@workspace/replica'

import enqueueStatement from './surql/mail-enqueue.surql'

/** Hears a mail that was not queued, by its code; never its address, its name or its link. */
export interface MailQueueLog {
  error(fields: { readonly code: string }, message: string): void
}

/** A mail job as a source's own transaction inserts it (`fn::job_enqueue($job)`). */
export type MailJobRow = ReturnType<typeof jobDraftRow>

export interface MailQueueOptions {
  /** The directory, whose `job` table the worker runs. */
  readonly directory: LocalDb
  /** When a queued mail falls due: at once, by this clock. */
  readonly clock: Clock
  readonly log: MailQueueLog
}

/**
 * How the gateway hands a mail to the worker: as a `send.email` job of the directory. A mail that
 * follows a change of the gateway's own is a job row (`job`) its change's transaction inserts, so it
 * commits with the change or not at all. A mail whose change committed elsewhere (Better Auth's, or
 * a write of its own already done) is queued on its own (`enqueue`): it starts at once and returns,
 * so the request that asked for it never waits for it, and a mail that could not be read, written or
 * queued is logged by its code. `drained` resolves once every mail started so far was queued or
 * failed, for a gateway that closes its directory.
 */
export class MailQueue {
  readonly #options: MailQueueOptions
  readonly #queuing = new Set<Promise<void>>()

  constructor(options: MailQueueOptions) {
    this.#options = options
  }

  /**
   * The job of the mail `payload`, for the change's own transaction; none, logged by its code, when
   * the mail is not one the worker sends.
   */
  job(what: string, payload: SendEmailPayload): MailJobRow | undefined {
    const draft = jobDraft(SEND_EMAIL, payload, { runAt: new Date(this.#options.clock.now()) })

    if (draft.isErr()) {
      this.#options.log.error({ code: draft.error.code }, `${what} was not queued`)

      return undefined
    }

    return jobDraftRow(draft.value)
  }

  /**
   * Starts queuing the mail `payload` resolves to, on its own; `what` names it in the log, unless the
   * read's failure has a message of its own. A directory that refuses the job is logged as
   * `data:WRITE_FAILED`. The read starts inside a promise callback, so a read that throws before it
   * hands anything back is logged by its code too (`mail:SEND_FAILED`), instead of escaping to the
   * caller.
   */
  enqueue(
    what: string,
    payload: () => ResultAsync<
      SendEmailPayload,
      { readonly code: string; readonly message?: string }
    >,
  ): void {
    const { directory, log } = this.#options
    const queued = Promise.resolve()
      .then(payload)
      .then(async (read) => {
        if (read.isErr()) {
          log.error({ code: read.error.code }, read.error.message ?? `${what} was not queued`)

          return
        }

        const job = this.job(what, read.value)

        if (job === undefined) {
          return
        }

        await directory.db.query(enqueueStatement, { job }).then(
          () => undefined,
          () => log.error({ code: 'data:WRITE_FAILED' }, `${what} could not be queued`),
        )
      })
      .catch(() => log.error({ code: 'mail:SEND_FAILED' }, `${what} failed`))

    this.#queuing.add(queued)
    void queued.then(() => this.#queuing.delete(queued))
  }

  /** Resolves once every mail started so far was queued, or failed to be. */
  async drained(): Promise<void> {
    await Promise.all(this.#queuing)
  }
}
