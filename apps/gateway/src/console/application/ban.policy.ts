import { err, errAsync, ok, type Result, ResultAsync } from 'neverthrow'

import type { DataError } from '@workspace/data'

import { type Refused, refused } from '../console-refusal'
import { accountIdOf } from '../domain/account-id.rule'
import { isOwnAccount } from '../domain/own-account.rule'

import type { ConsoleAsker, ConsolePorts } from './console.port'

/** What an operator bans an account with: its id, and why, for operators alone, or nothing. */
export interface BanInput {
  readonly id: string
  readonly reason?: string | undefined
}

/**
 * Bans the account `id` names: the operator's own account is refused `own-account` before its turn
 * is asked for and before anything is written (its own devices page signs it out everywhere). In
 * the account's turn the account is banned with `reason` and every session of it ended `banned`,
 * in one transaction (`AccountBans.ban`), an account gone `account-gone`; then, still in the turn,
 * its sockets close with 4004, so a lift of the ban that follows cannot be overtaken by the close.
 * An account banned already keeps its ban with the reason given now.
 */
export function banAccount(
  ports: Pick<ConsolePorts, 'turns' | 'bans' | 'sockets'>,
): (
  asker: ConsoleAsker,
  input: BanInput,
) => ResultAsync<void, Refused<'own-account' | 'account-gone'> | DataError> {
  return (asker, input) => {
    const identity = accountIdOf(input.id)

    if (identity === undefined) {
      return errAsync(refused('account-gone'))
    }

    if (isOwnAccount(asker.operator, identity)) {
      return errAsync(refused('own-account'))
    }

    return new ResultAsync(
      ports.turns.run(
        identity,
        async (): Promise<Result<void, Refused<'account-gone'> | DataError>> => {
          const banned = await ports.bans.ban(identity, input.reason)

          if (banned.isErr()) {
            return err(banned.error)
          }

          if (banned.value === 'gone') {
            return err(refused('account-gone'))
          }

          await ports.sockets.closeBanned(identity)

          return ok(undefined)
        },
      ),
    )
  }
}
