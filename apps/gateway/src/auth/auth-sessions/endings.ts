import { err, ok, type Result } from 'neverthrow'

import { type DataError, dataError, fromDriverValue } from '@workspace/data'
import { type DeviceSessionId, idSchemas } from '@workspace/ids'
import { z } from '@workspace/zod'

import { type DeviceSessionRow, toDeviceSessionRow } from '../device-session-rows'

/**
 * What ending one session of an identity did: ended it now, found it ended already (both with its
 * row), or found no such session of the identity.
 */
export type SessionRevoke =
  | { readonly kind: 'ended'; readonly row: DeviceSessionRow }
  | { readonly kind: 'already-ended'; readonly row: DeviceSessionRow }
  | { readonly kind: 'missing' }

/**
 * What a sign-out by token did: ended a session that was live until now (`ended`), or found none
 * live to end (`not-live`: one that had expired, now marked ended at its expiry, one ended
 * already, or no session at all).
 */
export type SignOutEnding = 'ended' | 'not-live'

/** What the ending of one session answers when the identity has such a session. */
const revokeAnswer = z.object({ ended: z.boolean(), row: z.unknown() })

/** What a sign-out by token answers: whether the row it marked was live, for each row marked. */
const signOutAnswer = z.array(z.boolean())

/** What an ending of several sessions answers: the device of each session marked, and whether it was live. */
const endedSessions = z.array(z.object({ device: z.string(), live: z.boolean() }))

/** What an ending of every session of an identity answers: the key of each session it marked. */
const markedSessions = z.array(idSchemas.device_session.schema)

/**
 * What a sign-in's admission against the limit of devices did: let it in as it is (`admitted`),
 * deleted its session, not confirmed past the limit (`asked`), let it in and signed out the other
 * device seen least recently (`signed-out`), or found its account banned and let nothing in, its
 * session ended `banned` unless the ban had ended it already (`banned`).
 */
export type SignInAdmission =
  | { readonly kind: 'admitted' }
  | { readonly kind: 'asked' }
  | { readonly kind: 'banned' }
  | { readonly kind: 'signed-out'; readonly device: string }

/** What the admission of a sign-in answers. */
const admissionAnswer = z.object({
  outcome: z.enum(['admitted', 'asked', 'banned', 'signed-out']),
  device: z.string().optional(),
})

/** The admission of a sign-in as the directory answered it. */
export function toSignInAdmission(value: unknown): Result<SignInAdmission, DataError> {
  const answer = admissionAnswer.safeParse(value)

  if (!answer.success) {
    return err(dataError('data:QUERY_FAILED', 'the admission of a sign-in has an unknown shape'))
  }

  const { outcome, device } = answer.data

  if (outcome !== 'signed-out') {
    return ok({ kind: outcome })
  }

  return device === undefined
    ? err(dataError('data:QUERY_FAILED', 'the admission of a sign-in signed out no device'))
    : ok({ kind: 'signed-out', device })
}

/**
 * How the admission of a sign-in would take it, judged before any session of it is written and
 * writing nothing: let it in as it is (`admitted`), ask it about the limit of devices (`asked`), or
 * let nothing in, its account banned (`banned`). The admission itself may still judge otherwise, a
 * device admitted or a ban committed in between.
 */
export type SignInJudgment = 'admitted' | 'asked' | 'banned'

/** What the judgment of a sign-in answers. */
const judgmentAnswer = z.enum(['admitted', 'asked', 'banned'])

/** The judgment of a sign-in as the directory answered it. */
export function toSignInJudgment(value: unknown): Result<SignInJudgment, DataError> {
  const answer = judgmentAnswer.safeParse(value)

  return answer.success
    ? ok(answer.data)
    : err(dataError('data:QUERY_FAILED', 'the judgment of a sign-in has an unknown shape'))
}

/**
 * What the admission of the session a first verification signed in did: let it in, its device
 * keeping it as its newest (`admitted`); found its account banned and let nothing in, the session
 * ended `banned` unless the ban had ended it already (`banned`); or found it no longer live, a reset
 * or another ending of every session of the account having ended it meanwhile (`gone`).
 */
export type VerifiedAdmission =
  | { readonly kind: 'admitted' }
  | { readonly kind: 'banned' }
  | { readonly kind: 'gone' }

/** What the admission of a verification's session answers. */
const verifiedAdmissionAnswer = z.object({ outcome: z.enum(['admitted', 'banned', 'gone']) })

/** The admission of a verification's session as the directory answered it. */
export function toVerifiedAdmission(value: unknown): Result<VerifiedAdmission, DataError> {
  const answer = verifiedAdmissionAnswer.safeParse(value)

  return answer.success
    ? ok({ kind: answer.data.outcome })
    : err(dataError('data:QUERY_FAILED', 'the admission of a verification has an unknown shape'))
}

/** The devices whose session an ending of several sessions ended while it was live, each once. */
export function toEndedDevices(value: unknown): Result<readonly string[], DataError> {
  const answer = endedSessions.safeParse(value)

  if (!answer.success) {
    return err(dataError('data:QUERY_FAILED', 'the ending of sessions has an unknown shape'))
  }

  return ok([...new Set(answer.data.filter(({ live }) => live).map(({ device }) => device))])
}

/** The sessions an ending of every session of an identity marked ended, as the directory answered them. */
export function toMarkedSessions(value: unknown): Result<readonly DeviceSessionId[], DataError> {
  const answer = markedSessions.safeParse(fromDriverValue(value))

  return answer.success
    ? ok(answer.data)
    : err(dataError('data:QUERY_FAILED', 'the ending of every session has an unknown shape'))
}

/** A sign-out as the directory answered it. */
export function toSignOutEnding(value: unknown): Result<SignOutEnding, DataError> {
  const answer = signOutAnswer.safeParse(value)

  if (!answer.success) {
    return err(dataError('data:QUERY_FAILED', 'the ending of a session has an unknown shape'))
  }

  return ok(answer.data.includes(true) ? 'ended' : 'not-live')
}

/** The ending of one session as the directory answered it; its row's values stay out of errors. */
export function toSessionRevoke(value: unknown): Result<SessionRevoke, DataError> {
  if (value === undefined || value === null) {
    return ok({ kind: 'missing' })
  }

  const answer = revokeAnswer.safeParse(value)

  if (!answer.success) {
    return err(dataError('data:QUERY_FAILED', 'the ending of a session has an unknown shape'))
  }

  const { ended } = answer.data

  return toDeviceSessionRow(answer.data.row).map(
    (row): SessionRevoke => (ended ? { kind: 'ended', row } : { kind: 'already-ended', row }),
  )
}
