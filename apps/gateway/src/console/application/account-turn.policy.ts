import { err, type Result, ResultAsync } from 'neverthrow'

import type { DataError } from '@workspace/data'
import type { IdentityId } from '@workspace/ids'

import type { AccountCard } from '../account-directory'
import { type Refused, refused } from '../console-refusal'

import type { ConsolePorts } from './console.port'

/**
 * Runs `work` on the account of `identity` in its turn (`turns`, by its identity's key), once the
 * work asked of the account before it is done: the account is read there, so one removed
 * meanwhile is `account-gone` and `work` never runs, and `work` gets the account as it is in
 * that turn.
 */
export function inAccountTurn<T, E>(
  ports: Pick<ConsolePorts, 'turns' | 'accounts'>,
  identity: IdentityId,
  work: (account: AccountCard) => ResultAsync<T, E>,
): ResultAsync<T, E | Refused<'account-gone'> | DataError> {
  return new ResultAsync(
    ports.turns.run(
      identity,
      async (): Promise<Result<T, E | Refused<'account-gone'> | DataError>> => {
        const account = await ports.accounts.read(identity)

        if (account.isErr()) {
          return err(account.error)
        }

        return account.value === undefined
          ? err(refused('account-gone'))
          : await work(account.value)
      },
    ),
  )
}
