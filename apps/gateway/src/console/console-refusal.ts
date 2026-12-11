import { retryAfterSeconds } from '../limits/too-many'

/**
 * The codes the console refuses a call with, besides a missing session (`unauthorized`, the
 * entry's own) and a failure of the gateway (`internal`).
 */
export type ConsoleRefusalCode =
  | 'bad-request'
  | 'name-required'
  | 'name-too-long'
  | 'email-invalid'
  | 'not-operator'
  | 'account-gone'
  | 'own-account'
  | 'last-admin'
  | 'email-taken'
  | 'verified-before'
  | 'two-factor-changed'
  | 'failed'
  | 'rate-limited'

/**
 * The codes of a refusal that says nothing more: a mail past its allowance also says when to ask
 * again.
 */
export type PlainRefusalCode = Exclude<ConsoleRefusalCode, 'rate-limited'>

/**
 * The codes an operator's action refuses a call with, for what was asked or for the account's
 * state; who may call, and the shape of a call, are the entry's.
 */
export type RefusalCode = Exclude<PlainRefusalCode, 'bad-request' | 'not-operator'>

/** An action refused with one of `Code`. */
export interface Refused<Code extends PlainRefusalCode = RefusalCode> {
  readonly kind: 'refused'
  readonly code: Code
}

/** A mail past its allowance: when to ask again, in whole seconds, at least one. */
export interface RateLimited {
  readonly kind: 'rate-limited'
  readonly retryAfter: number
}

export function refused<Code extends PlainRefusalCode>(code: Code): Refused<Code> {
  return { kind: 'refused', code }
}

/** The refusal of a mail past its allowance, which says when to ask again. */
export function limitRefusal(allowance: { readonly retryAfterMs: number }): RateLimited {
  return { kind: 'rate-limited', retryAfter: retryAfterSeconds(allowance.retryAfterMs) }
}
