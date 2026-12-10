import { errAsync, okAsync, type ResultAsync } from 'neverthrow'

import type { DataError } from '@workspace/data'

import type { AccountCard } from '../account-directory'
import { type Refused, refused } from '../console-refusal'
import { accountIdOf } from '../domain/account-id.rule'

import type { ConsoleAsker, ConsolePorts } from './console.port'

/** What an operator asks an account's card for: its id. */
export interface ReadInput {
  readonly id: string
}

/** The card of the account `id` names: `account-gone` for an id no account has, of the form or not. */
export function readAccount(
  ports: Pick<ConsolePorts, 'accounts'>,
): (
  asker: ConsoleAsker,
  input: ReadInput,
) => ResultAsync<AccountCard, Refused<'account-gone'> | DataError> {
  return (_asker, { id }) => {
    const identity = accountIdOf(id)

    if (identity === undefined) {
      return errAsync(refused('account-gone'))
    }

    return ports.accounts
      .read(identity)
      .andThen((account) =>
        account === undefined ? errAsync(refused('account-gone')) : okAsync(account),
      )
  }
}
