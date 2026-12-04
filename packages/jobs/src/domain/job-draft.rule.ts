import { err, ok, type Result } from 'neverthrow'

import type { JobId } from '@workspace/ids'
import { jobIdFactory } from '@workspace/ids'

import type { JobKind, JobPayload } from './job'
import { jobIdFromKey } from './job-id.rule'

/**
 * A job as its source hands it over, ready to be inserted in the source's own transaction: its id,
 * derived from its key when it has one, its kind, its checked payload and when it falls due.
 */
export interface JobDraft {
  readonly id: JobId
  readonly kind: string
  readonly payload: JobPayload
  readonly runAt: Date
  readonly key?: string
}

/** A payload its kind refuses; no value of the payload is kept. */
export interface JobDraftRefused {
  readonly code: 'jobs:PAYLOAD_INVALID'
  readonly kind: string
}

/**
 * Drafts a job of `kind`: the payload is checked by the kind's schema, the id derived from `key`
 * (a child job, a recurring job) or minted at random (a job a source writes once).
 */
export function jobDraft<P extends JobPayload>(
  kind: JobKind<P>,
  payload: unknown,
  at: { readonly runAt: Date; readonly key?: string },
): Result<JobDraft, JobDraftRefused> {
  const parsed = kind.payload.safeParse(payload)

  if (!parsed.success) {
    return err({ code: 'jobs:PAYLOAD_INVALID', kind: kind.name })
  }

  const base = { kind: kind.name, payload: parsed.data, runAt: at.runAt }

  return ok(
    at.key === undefined
      ? { id: jobIdFactory.create(), ...base }
      : { id: jobIdFromKey(at.key), ...base, key: at.key },
  )
}
