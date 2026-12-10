import { errAsync, okAsync, ResultAsync } from 'neverthrow'

import type { DataError } from '@workspace/data'

import { type Refused, refused } from '../console-refusal'
import { accountIdOf } from '../domain/account-id.rule'

import type { ConsoleAsker, ConsolePorts } from './console.port'

/** What an operator lifts an account's ban with: its id. */
export interface UnbanInput {
  readonly id: string
}

/**
 * Lifts the ban of the account `id` names, and its reason, in the account's turn
 * (`AccountBans.unban`); nothing ends, nothing closes. An account gone answers `account-gone`.
 */
export function unbanAccount(
  ports: Pick<ConsolePorts, 'turns' | 'bans'>,
): (
  asker: ConsoleAsker,
  input: UnbanInput,
) => ResultAsync<void, Refused<'account-gone'> | DataError> {
  return (_asker, input) => {
    const identity = accountIdOf(input.id)

    if (identity === undefined) {
      return errAsync(refused('account-gone'))
    }

    return new ResultAsync(
      ports.turns.run(identity, () =>
        ports.bans
          .unban(identity)
          .andThen((outcome) =>
            outcome === 'gone' ? errAsync(refused('account-gone')) : okAsync(undefined),
          ),
      ),
    )
  }
}
