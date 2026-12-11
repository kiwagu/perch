/**
 * The codes of the gateway's procedures, as plain data with no import, so a page's first script
 * can take a procedure's codes without loading the contract: the codes every procedure may refuse
 * a call with whatever it is (`ENTRY_CODES`), each procedure's own codes beyond them
 * (`PROCEDURE_CODES`, by the platform action it serves), and the HTTP status each code answers
 * with (`REFUSAL_STATUS`).
 */

/** What any call may be refused or failed with: a request of the wrong shape, no live session, a failure of the gateway. */
export const ENTRY_CODES = ['bad-request', 'unauthorized', 'internal'] as const

/**
 * Each procedure's own codes, beyond `ENTRY_CODES`, by the platform action it serves, in the order
 * the platform lists them. `failed`, the platform's "anything else fails", is no procedure's code
 * but `accounts.rename`'s, which answers it for an account that has no profile to carry a name.
 */
export const PROCEDURE_CODES = {
  'accounts.list': ['not-operator'],
  'accounts.read': ['not-operator', 'account-gone'],
  'accounts.rename': ['name-required', 'name-too-long', 'not-operator', 'account-gone', 'failed'],
  'accounts.change-email': [
    'email-invalid',
    'email-taken',
    'rate-limited',
    'not-operator',
    'account-gone',
  ],
  'accounts.ban': ['own-account', 'not-operator', 'account-gone'],
  'accounts.unban': ['not-operator', 'account-gone'],
  'accounts.revoke-sessions': ['own-account', 'not-operator', 'account-gone'],
  'accounts.remove-two-factor': [
    'two-factor-changed',
    'own-account',
    'not-operator',
    'account-gone',
  ],
  'accounts.send-reset': ['rate-limited', 'not-operator', 'account-gone'],
  'accounts.resend-verification': [
    'verified-before',
    'rate-limited',
    'not-operator',
    'account-gone',
  ],
  'accounts.remove': ['last-admin', 'own-account', 'not-operator', 'account-gone'],
} as const

/** A platform action a procedure serves. */
export type ProcedureName = keyof typeof PROCEDURE_CODES

/** A code of the procedure `P` beyond the entry codes. */
export type ProcedureCode<P extends ProcedureName> = (typeof PROCEDURE_CODES)[P][number]

/**
 * The status each code answers with: a request that breaks its shape or its rules 400, no live
 * session 401, an account without the role 403, an account no longer there 404, an action the
 * account's state refuses 409, a mail past its allowance 429, a failure of the gateway 500.
 */
export const REFUSAL_STATUS = {
  'bad-request': 400,
  'name-required': 400,
  'name-too-long': 400,
  'email-invalid': 400,
  unauthorized: 401,
  'not-operator': 403,
  'account-gone': 404,
  'own-account': 409,
  'last-admin': 409,
  'email-taken': 409,
  'verified-before': 409,
  'two-factor-changed': 409,
  failed: 409,
  'rate-limited': 429,
  internal: 500,
} as const

/** A code a procedure may answer with. */
export type RefusalCode = keyof typeof REFUSAL_STATUS
