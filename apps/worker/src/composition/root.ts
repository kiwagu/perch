/**
 * The worker's composition root: the only module of the worker that opens the database and builds
 * the jobs' store, executor and loop over it.
 */

import type { ResultAsync } from 'neverthrow'

import { connectLocalDb, type DataError, type Engines, type LocalDb } from '@workspace/data'
import { JOB_CODES, JOB_LIMITS, JobExecutor, JobHandlers, type JobStore } from '@workspace/jobs'
import { SurrealJobStore } from '@workspace/jobs/adapters'
import type { Logger } from '@workspace/logger'
import type { Clock } from '@workspace/replica'

import { SurrealLinkStates, sendEmail } from '../deliveries'
import { ExecutorLoop } from '../executor'
import { jobsPurge } from '../jobs-purge'
import type { MailPort } from '../mail'

export interface WorkerRootOptions {
  readonly engines: Engines
  /** The database's address: a server's WebSocket endpoint, or an embedded engine's. */
  readonly url: string
  /** The worker's user of the database alone; an embedded database needs none. */
  readonly credentials?: { readonly username: string; readonly password: string }
  readonly namespace: string
  readonly database: string
  /** Where the account mails go: the SMTP server the worker checked at start, or a spec's outbox. */
  readonly mail: MailPort
  readonly clock: Clock
  readonly log: Logger
  /** The handlers the worker runs: the worker's own unless given. */
  readonly handlers?: (store: JobStore, clock: Clock) => JobHandlers
}

export interface WorkerRoot {
  /**
   * Waits until the database holds the job table (logging `jobs:SCHEMA_PENDING` every five
   * seconds), seeds the recurring jobs, starts the loop and logs `worker ready`: `ready`, or
   * `closed` when the root was closed first.
   */
  start(): Promise<'ready' | 'closed'>
  /** Stops the loop, then closes the database. */
  close(): Promise<void>
}

/** What the worker's own handlers run on. */
export interface WorkerHandlersOptions {
  readonly store: JobStore
  readonly db: LocalDb
  readonly mail: MailPort
  readonly clock: Clock
  readonly log: Logger
}

/** The jobs this worker runs: the purge of finished jobs, and the mails sent to an address. */
export function workerHandlers(options: WorkerHandlersOptions): JobHandlers {
  const { store, db, mail, clock, log } = options

  return new JobHandlers()
    .add(jobsPurge({ store, clock }))
    .add(sendEmail({ mail, links: new SurrealLinkStates({ db }), clock, log }))
}

/**
 * Opens the database as the worker's own user, without the schema step (the gateway owns the
 * schema), and builds the worker over it.
 */
export function createWorkerRoot(options: WorkerRootOptions): ResultAsync<WorkerRoot, DataError> {
  const credentials = options.credentials
    ? {
        credentials: {
          ...options.credentials,
          namespace: options.namespace,
          database: options.database,
        },
      }
    : {}

  return connectLocalDb({
    engines: options.engines,
    url: options.url,
    namespace: options.namespace,
    database: options.database,
    // The worker serves no request that could fail instead: after an outage of any length it
    // picks its database up again rather than keep polling a connection that gave up.
    keepReconnecting: true,
    ...credentials,
  }).map((db) => {
    const { clock, log } = options
    const store = new SurrealJobStore({ db })
    const handlers = options.handlers
      ? options.handlers(store, clock)
      : workerHandlers({ store, db, mail: options.mail, clock, log })
    const executor = new JobExecutor({ store, handlers, clock, log })
    const loop = new ExecutorLoop({ executor, clock, log })
    const state = { closed: false, wake: (): void => undefined }

    /** Waits `ms` on the clock, or until the root closes. */
    const pause = (ms: number): Promise<void> =>
      new Promise((resolve) => {
        const cancel = clock.schedule(ms, resolve)

        state.wake = () => {
          cancel()
          resolve()
        }
      })

    /** Whether the job table is there and the recurring jobs are seeded. */
    const prepared = async (): Promise<boolean> => {
      const present = await store.tablePresent()

      if (present.isErr()) {
        log.error({ code: present.error.code }, 'could not read the job table')

        return false
      }

      if (!present.value) {
        log.warn({ code: JOB_CODES.schemaPending }, 'waiting for the job table')

        return false
      }

      const seeded = await executor.seed()

      if (seeded.isErr()) {
        log.error({ code: seeded.error.code }, 'could not seed the recurring jobs')
      }

      return seeded.isOk()
    }

    const start = async (): Promise<'ready' | 'closed'> => {
      while (!state.closed) {
        if (await prepared()) {
          if (state.closed) {
            break
          }

          loop.start()
          log.info({ kinds: executor.kinds() }, 'worker ready')

          return 'ready'
        }

        await pause(JOB_LIMITS.schemaRetryMs)
      }

      return 'closed'
    }

    const close = async (): Promise<void> => {
      state.closed = true
      state.wake()
      await loop.stop()
      await db.close()
    }

    return { start, close }
  })
}
