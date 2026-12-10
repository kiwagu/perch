import { err, errAsync, ok, type Result, ResultAsync } from 'neverthrow'

import type { DataError } from '@workspace/data'

import { type Refused, refused } from '../console-refusal'
import { accountIdOf } from '../domain/account-id.rule'
import { isOwnAccount } from '../domain/own-account.rule'

import type { ConsoleAsker, ConsolePorts } from './console.port'

/** What an operator resets an account's second factor with: its id and the factor its card showed. */
export interface RemoveTwoFactorInput {
  readonly id: string
  readonly factor: string
}

/**
 * Turns off the second factor of the account `id` names, the one its card showed (`factor`, the
 * key of its two-factor row): the operator's own account is refused `own-account` before its turn
 * is asked for and before anything is written (its own settings turn its factor off). In the
 * account's turn, one step of the directory (`AccountTwoFactors.reset`) judges that the factor is
 * on and is still `factor`, and only then turns it off, removes every passkey and pending
 * registration of one, ends the pending two-factor challenges and every session of the account not
 * ended already (a live one `revoked`, an expired one at its expiry), the notice of the reset
 * queued with it: a factor that is off, or off and on anew, or of another form, is refused
 * `two-factor-changed` with nothing changed and nothing sent, an account gone `account-gone`. Once
 * the reset committed, still in the turn, every socket the account held when the reset began and
 * every socket of a session it ended close with 4001, as after a sign-out everywhere.
 */
export function removeAccountTwoFactor(
  ports: Pick<ConsolePorts, 'turns' | 'twoFactors' | 'mails' | 'sockets'>,
): (
  asker: ConsoleAsker,
  input: RemoveTwoFactorInput,
) => ResultAsync<void, Refused<'two-factor-changed' | 'own-account' | 'account-gone'> | DataError> {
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
        async (): Promise<
          Result<void, Refused<'two-factor-changed' | 'account-gone'> | DataError>
        > => {
          // The notice of the reset commits with it, or not at all.
          const notice = await ports.mails.twoFactorRemovedJob(identity)
          const mark = ports.sockets.mark()
          const reset = await ports.twoFactors.reset(identity, input.factor, notice)

          if (reset.isErr()) {
            return err(reset.error)
          }

          if (reset.value.kind === 'gone') {
            return err(refused('account-gone'))
          }

          if (reset.value.kind === 'changed') {
            return err(refused('two-factor-changed'))
          }

          await ports.sockets.closeEnded(identity, mark, reset.value.ended)

          return ok(undefined)
        },
      ),
    )
  }
}
