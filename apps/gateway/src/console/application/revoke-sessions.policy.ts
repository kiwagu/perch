import { errAsync, ResultAsync } from 'neverthrow'

import type { DataError } from '@workspace/data'

import { type Refused, refused } from '../console-refusal'
import { accountIdOf } from '../domain/account-id.rule'
import { isOwnAccount } from '../domain/own-account.rule'

import { inAccountTurn } from './account-turn.policy'
import type { ConsoleAsker, ConsolePorts } from './console.port'

/** What an operator signs an account out everywhere with: its id. */
export interface RevokeSessionsInput {
  readonly id: string
}

/**
 * Signs the account `id` names out of every device: the operator's own account is refused
 * `own-account` before its turn is asked for and before anything is written (its own devices page
 * signs it out everywhere). In the account's turn, where it is read again (`account-gone` once
 * removed), every session of it ends as its own sign-out everywhere ends them
 * (`AuthSessions.revokeAll`: a live one `revoked`, an expired one at its expiry); once that
 * committed, still in the turn, every socket the account held when the action began and every
 * socket of a session it ended close with 4001. The account's own sign-in once that committed,
 * which takes no turn of the account, keeps its session and its sockets.
 */
export function revokeAccountSessions(
  ports: Pick<ConsolePorts, 'turns' | 'accounts' | 'sessions' | 'sockets'>,
): (
  asker: ConsoleAsker,
  input: RevokeSessionsInput,
) => ResultAsync<void, Refused<'own-account' | 'account-gone'> | DataError> {
  return (asker, input) => {
    const identity = accountIdOf(input.id)

    if (identity === undefined) {
      return errAsync(refused('account-gone'))
    }

    if (isOwnAccount(asker.operator, identity)) {
      return errAsync(refused('own-account'))
    }

    return inAccountTurn(ports, identity, () => {
      const mark = ports.sockets.mark()

      return ports.sessions
        .revokeAll(identity)
        .andThen((ended) =>
          ResultAsync.fromSafePromise(ports.sockets.closeEnded(identity, mark, ended)),
        )
    })
  }
}
