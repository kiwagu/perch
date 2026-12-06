import type { ResultAsync } from 'neverthrow'

import type { JobId } from '@workspace/ids'

import type { JobFailure, JobKind, JobPayload, RecurringSchedule } from '../domain/job'
import type { JobDraft } from '../domain/job-draft.rule'

/** What an attempt is given besides its payload. */
export interface AttemptContext {
  /** Aborted when the attempt is cut or its worker stops: a handler checks it before each write. */
  readonly signal: AbortSignal
  readonly job: { readonly id: JobId; readonly failures: number; readonly expiries: number }
}

/** A successful attempt: the payload to keep, the children to make, and for a recurring kind
 * whether to run again at once instead of at its next slot. */
export interface JobDone<P extends JobPayload> {
  readonly payload?: P
  readonly children?: readonly JobDraft[]
  readonly again?: true
}

/** What runs the jobs of one kind. */
export interface JobHandler<P extends JobPayload> {
  readonly kind: JobKind<P>
  /** A recurring kind keeps one row, which every ending sets waiting for its next slot. */
  readonly recurring?: RecurringSchedule
  /** The payload's fields that carry a token, removed when the job finishes. */
  readonly tokens?: readonly (keyof P & string)[]
  run(payload: P, context: AttemptContext): ResultAsync<JobDone<P>, JobFailure>
}

/** A handler as the registry keeps it: it checks the payload with its kind's schema first. */
export interface RegisteredJobHandler {
  readonly kind: string
  readonly recurring?: RecurringSchedule
  readonly tokens: readonly string[]
  run(payload: unknown, context: AttemptContext): ResultAsync<JobDone<JobPayload>, JobFailure>
}
