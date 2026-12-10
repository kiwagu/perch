import { errAsync, type ResultAsync } from 'neverthrow'

import type { DataError } from '@workspace/data'

import { limitRefusal, type RateLimited, type Refused, refused } from '../console-refusal'
import { accountIdOf } from '../domain/account-id.rule'

import { inAccountTurn } from './account-turn.policy'
import type { ConsoleAsker, ConsolePorts } from './console.port'

/** What an operator sends an account its verification mail again with: its id. */
export interface ResendVerificationInput {
  readonly id: string
}

/**
 * Sends the account `id` names its verification mail again, as the account could ask it. In the
 * account's turn, where it is read again (`account-gone` once removed), an account whose email is
 * verified is refused `verified-before`, nothing sent; otherwise one of the email's verification
 * mails is taken against the operator's address (`RequestLimits.verificationMail`:
 * `rate-limited`), and Better Auth is asked to send the mail again with the email alone, as a
 * visitor asks it, at the gateway the operator's call reached (`resendVerification`). No turn of
 * the email is taken: a verification of the email, which takes that turn alone, can verify the
 * account after it was read unverified and before the resend, which then mails nothing while this
 * still answers done, a residue accepted.
 */
export function resendAccountVerification(
  ports: Pick<ConsolePorts, 'turns' | 'accounts' | 'limits' | 'resendVerification'>,
): (
  asker: ConsoleAsker,
  input: ResendVerificationInput,
) => ResultAsync<void, Refused<'verified-before' | 'account-gone'> | RateLimited | DataError> {
  return (asker, input) => {
    const identity = accountIdOf(input.id)

    if (identity === undefined) {
      return errAsync(refused('account-gone'))
    }

    return inAccountTurn(
      ports,
      identity,
      ({
        email,
        emailVerified,
      }): ResultAsync<void, Refused<'verified-before'> | RateLimited | DataError> => {
        if (emailVerified) {
          return errAsync(refused('verified-before'))
        }

        const mails = ports.limits.verificationMail(asker.from, email)

        if (!mails.allowed) {
          return errAsync(limitRefusal(mails))
        }

        return ports
          .resendVerification(email, { origin: asker.origin, signal: asker.signal })
          .map(() => undefined)
      },
    )
  }
}
