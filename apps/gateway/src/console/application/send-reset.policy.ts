import { errAsync, okAsync, ResultAsync } from 'neverthrow'

import type { DataError } from '@workspace/data'

import { limitRefusal, type RateLimited, type Refused, refused } from '../console-refusal'
import { accountIdOf } from '../domain/account-id.rule'

import { inAccountTurn } from './account-turn.policy'
import type { ConsoleAsker, ConsolePorts } from './console.port'

/** What an operator sends an account its reset mail with: its id. */
export interface SendResetInput {
  readonly id: string
}

/** The failure of a reset mail Better Auth refused. */
const REFUSED_RESET: DataError = {
  code: 'data:WRITE_REJECTED',
  message: 'the reset mail of an account was refused',
}

/**
 * Sends the account `id` names the reset mail it could ask for itself. In the account's turn, where
 * it is read again (`account-gone` once removed), one of the reset mails of the email the account
 * has there is taken, against the operator's address and the email's own allowance
 * (`RequestLimits.resetMail`: `rate-limited`, nothing asked), so the email that pays is the one the
 * mail goes to: a change of the email confirmed meanwhile takes the same turn, and lands wholly
 * before this read or after the mail. Then, in that email's turn, as the account's own request
 * takes it, Better Auth keeps a new link, the account's earlier ones ending, and the mail starts
 * in the account's language (`AccountPasswords.requestReset`); a reset Better Auth refused is a
 * failure.
 */
export function sendAccountReset(
  ports: Pick<ConsolePorts, 'turns' | 'accounts' | 'limits' | 'passwords'>,
): (
  asker: ConsoleAsker,
  input: SendResetInput,
) => ResultAsync<void, Refused<'account-gone'> | RateLimited | DataError> {
  return (asker, input) => {
    const identity = accountIdOf(input.id)

    if (identity === undefined) {
      return errAsync(refused('account-gone'))
    }

    return inAccountTurn(
      ports,
      identity,
      ({ email }): ResultAsync<void, RateLimited | DataError> => {
        const mails = ports.limits.resetMail(asker.from, email)

        if (!mails.allowed) {
          return errAsync(limitRefusal(mails))
        }

        return new ResultAsync(
          ports.turns.run(email, () => ports.passwords.requestReset(email)),
        ).andThen((asked) => (asked === 'asked' ? okAsync(undefined) : errAsync(REFUSED_RESET)))
      },
    )
  }
}
