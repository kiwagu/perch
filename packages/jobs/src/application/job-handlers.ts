import { errAsync } from 'neverthrow'

import { JOB_CODES, type JobPayload } from '../domain/job'

import type { JobHandler, RegisteredJobHandler } from './job-handler'
import { JobKindTakenException } from './job-kind-taken.exception'

/** Wraps `handler` so that it checks the payload with its kind's schema before it runs. */
function registered<P extends JobPayload>(handler: JobHandler<P>): RegisteredJobHandler {
  const schedule = handler.recurring === undefined ? {} : { recurring: handler.recurring }

  return {
    kind: handler.kind.name,
    ...schedule,
    tokens: handler.tokens ?? [],
    run: (payload, context) => {
      const parsed = handler.kind.payload.safeParse(payload)

      return parsed.success
        ? handler.run(parsed.data, context)
        : errAsync({ code: JOB_CODES.payloadInvalid, terminal: true })
    },
  }
}

/**
 * The handlers a worker runs, one per kind: a worker claims only these kinds, so a kind it does
 * not know waits for a worker that does.
 */
export class JobHandlers {
  readonly #handlers: readonly RegisteredJobHandler[]

  constructor(handlers: readonly RegisteredJobHandler[] = []) {
    this.#handlers = handlers
  }

  /** The registry with `handler` added; a kind that has a handler already is refused. */
  add<P extends JobPayload>(handler: JobHandler<P>): JobHandlers {
    if (this.get(handler.kind.name) !== undefined) {
      throw new JobKindTakenException(handler.kind.name)
    }

    return new JobHandlers([...this.#handlers, registered(handler)])
  }

  kinds(): readonly string[] {
    return this.#handlers.map((handler) => handler.kind)
  }

  get(kind: string): RegisteredJobHandler | undefined {
    return this.#handlers.find((handler) => handler.kind === kind)
  }

  recurring(): readonly RegisteredJobHandler[] {
    return this.#handlers.filter((handler) => handler.recurring !== undefined)
  }
}
