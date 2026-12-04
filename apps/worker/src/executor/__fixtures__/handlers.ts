/** Handlers of test kinds for the loop's specs: each attempt answers when the spec says. */

import { errAsync, okAsync, ResultAsync } from 'neverthrow'

import type { JobDone, JobFailure, JobHandler, JobPayload } from '@workspace/jobs'
import { z } from '@workspace/zod'

type Answer = ResultAsync<JobDone<JobPayload>, JobFailure>

const anyPayload = z.object({}).passthrough()

/** A kind that answers done at once. */
export const quick = (name: string): JobHandler<JobPayload> => ({
  kind: { name, payload: anyPayload },
  run: () => okAsync({}),
})

/** A kind that waits for its signal, then answers `afterAbort`. */
export const abortable = (name: string, afterAbort: 'done' | 'failed'): JobHandler<JobPayload> => ({
  kind: { name, payload: anyPayload },
  run: (_payload, { signal }) =>
    ResultAsync.fromSafePromise(
      new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve())),
    ).andThen(
      (): Answer =>
        afterAbort === 'done' ? okAsync({}) : errAsync({ code: 'test:ABORTED', terminal: false }),
    ),
})

/**
 * A kind whose attempts ignore their signal and answer only when `release()` lets them, all at
 * once, as a transport with timers of its own would; `runs` counts the attempts.
 */
export function stuck(name: string) {
  const waiting: Array<() => void> = []
  const state = { runs: 0 }
  const handler: JobHandler<JobPayload> = {
    kind: { name, payload: anyPayload },
    run: () => {
      state.runs += 1

      return ResultAsync.fromSafePromise(
        new Promise<void>((resolve) => waiting.push(resolve)),
      ).andThen((): Answer => okAsync({}))
    },
  }

  return {
    handler,
    state,
    /** Lets every attempt waiting so far answer done. */
    release: (count = waiting.length) => {
      for (const resolve of waiting.splice(0, count)) {
        resolve()
      }
    },
  }
}
