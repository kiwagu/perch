import { errAsync, okAsync, type ResultAsync } from 'neverthrow'

import type { DataError } from '@workspace/data'
import type { IdentityId } from '@workspace/ids'
import { CONTRACT_VALUES } from '@workspace/kernel'
import { z } from '@workspace/zod'

import { limitRefusal, type RateLimited, type Refused, refused } from '../console-refusal'
import { accountIdOf } from '../domain/account-id.rule'

import { inAccountTurn } from './account-turn.policy'
import type { ConsoleAsker, ConsolePorts } from './console.port'

/** What an operator changes an account's email with: its id and the new email. */
export interface ChangeEmailInput {
  readonly id: string
  readonly email: string
}

/** A new email as the account's own change takes it, at most the `email` value's length. */
const newEmailShape = z.email().max(CONTRACT_VALUES.email.maxLength)

/**
 * In the account's turn: `false`, nothing changed, when `newEmail` is the account's own `email`
 * or another account's; otherwise the account's pending change of its email ends, a new one from
 * `email` to `newEmail` is kept, and the mail to `newEmail` with its link starts: `true`.
 */
function keepChange(
  ports: Pick<ConsolePorts, 'sessions' | 'emailChanges' | 'mails'>,
  identity: IdentityId,
  email: string,
  newEmail: string,
): ResultAsync<boolean, DataError> {
  const taken: ResultAsync<boolean, DataError> =
    newEmail === email
      ? okAsync(true)
      : ports.sessions.identityOf(newEmail).map((holder) => holder !== undefined)

  return taken.andThen((isTaken) =>
    isTaken
      ? okAsync(false)
      : ports.emailChanges
          .cancel(identity)
          .andThen(() => ports.emailChanges.ask(identity, email, newEmail))
          .map((token) => {
            ports.mails.confirmEmail(identity, newEmail, token)

            return true
          }),
  )
}

/**
 * The account's own change of its email, without its password: the new email, lower case and
 * trimmed, that is no email (at most the `email` value's length) is `email-invalid` before
 * anything is taken; then one of the operator's address's mails and one of the account's changes
 * within their window are taken (`RequestLimits.emailChangeMail`, `rate-limited`), before the
 * account's turn, so an account gone meanwhile still costs one; in the account's turn, the
 * account's own email, or one another account holds, is `email-taken`, nothing changed and
 * nothing sent; any other ends the account's pending change, keeps the new one and starts the
 * mail to the new email with its link. The account keeps its email until the link is opened.
 */
export function changeAccountEmail(
  ports: Pick<
    ConsolePorts,
    'turns' | 'accounts' | 'sessions' | 'emailChanges' | 'mails' | 'limits'
  >,
): (
  asker: ConsoleAsker,
  input: ChangeEmailInput,
) => ResultAsync<
  void,
  Refused<'email-invalid' | 'email-taken' | 'account-gone'> | RateLimited | DataError
> {
  return (asker, input) => {
    const identity = accountIdOf(input.id)

    if (identity === undefined) {
      return errAsync(refused('account-gone'))
    }

    const newEmail = newEmailShape.safeParse(input.email.trim().toLowerCase())

    if (!newEmail.success) {
      return errAsync(refused('email-invalid'))
    }

    const mails = ports.limits.emailChangeMail(asker.from, identity)

    if (!mails.allowed) {
      return errAsync(limitRefusal(mails))
    }

    return inAccountTurn(ports, identity, (account) =>
      keepChange(ports, identity, account.email, newEmail.data).andThen((kept) =>
        kept ? okAsync(undefined) : errAsync(refused('email-taken')),
      ),
    )
  }
}
