import { errAsync, okAsync, ResultAsync } from 'neverthrow'

import { dataError } from '@workspace/data'

import type { AuthInstance } from '../auth/auth-instance'
import { FRONT_PREFIX } from '../config'

import type { ResendVerification } from './application/console.port'

/** Better Auth's resend of the verification mail, at the path it serves it under. */
const RESEND_PATH = `${FRONT_PREFIX}/auth/send-verification-email`

/**
 * The resend of an account's verification mail, over Better Auth's handler: a request at its path
 * on the gateway the operator's call reached (`origin`), with the email alone and no header of
 * the operator's call, so Better Auth sees no session and runs its path for a visitor, as the
 * auth mount's resend asks it; the call's signal is passed on. A 200 is `sent`; any other answer,
 * or a handler that throws, is a failure of the gateway.
 */
export function verificationResend(auth: Pick<AuthInstance, 'handler'>): ResendVerification {
  return (email, { origin, signal }) =>
    ResultAsync.fromPromise(
      auth.handler(
        new Request(new URL(RESEND_PATH, origin).href, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ email }),
          signal,
        }),
      ),
      () => dataError('data:WRITE_FAILED', 'the verification mail could not be asked for'),
    ).andThen((answer) =>
      answer.status === 200
        ? okAsync('sent' as const)
        : errAsync(
            dataError('data:WRITE_FAILED', `the verification mail was answered ${answer.status}`),
          ),
    )
}
