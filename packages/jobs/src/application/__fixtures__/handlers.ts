/** Handlers of test kinds for the executor's specs, each answering as the spec asks. */

import { errAsync, okAsync, type ResultAsync } from 'neverthrow'

import { z } from '@workspace/zod'

import type { JobFailure, JobPayload } from '../../domain/job'
import type { JobDraft } from '../../domain/job-draft.rule'
import type { JobDone, JobHandler } from '../job-handler'

/** Daily at 03:00 UTC. */
export const DAILY = { everyMs: 86_400_000, offsetMs: 10_800_000 } as const

const anyPayload = z.object({}).passthrough()

/** A kind that answers `answer()` at every attempt, counting its runs in `runs`. */
export function answering(
  name: string,
  answer: () => ResultAsync<JobDone<JobPayload>, JobFailure>,
  runs: unknown[] = [],
): JobHandler<JobPayload> {
  return {
    kind: { name, payload: anyPayload },
    run: (payload) => {
      runs.push(payload)

      return answer()
    },
  }
}

export const succeeding = (name: string, runs: unknown[] = []) =>
  answering(name, () => okAsync({}), runs)

export const failing = (name: string, code = 'test:FAILED', terminal = false) =>
  answering(name, () => errAsync({ code, terminal }))

/** A kind whose payload carries a link token and the address it goes to. */
export function linking(
  answer: () => ResultAsync<JobDone<{ readonly link: string; readonly to: string }>, JobFailure>,
  children: readonly JobDraft[] = [],
): JobHandler<{ readonly link: string; readonly to: string }> {
  return {
    kind: { name: 'test.link', payload: z.object({ link: z.string(), to: z.string() }) },
    tokens: ['link'],
    run: () => answer().map((done) => ({ ...done, children })),
  }
}

/** A kind whose attempt throws instead of answering. */
export function throwing(name: string): JobHandler<JobPayload> {
  return {
    kind: { name, payload: anyPayload },
    run: () => {
      throw new TypeError('a broken handler')
    },
  }
}

/** A daily kind that answers `answer()`. */
export function daily(
  name: string,
  answer: () => ResultAsync<JobDone<JobPayload>, JobFailure>,
  runs: unknown[] = [],
): JobHandler<JobPayload> {
  return { ...answering(name, answer, runs), recurring: DAILY }
}
