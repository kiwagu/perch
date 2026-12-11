import { errAsync, okAsync, type ResultAsync } from 'neverthrow'

import type { DataError } from '@workspace/data'

import { profileNameOf } from '../../auth/profile-name'
import { type Refused, refused } from '../console-refusal'
import { accountIdOf } from '../domain/account-id.rule'

import { inAccountTurn } from './account-turn.policy'
import type { ConsoleAsker, ConsolePorts } from './console.port'

/** What an operator renames an account with: its id and the name. */
export interface RenameInput {
  readonly id: string
  readonly name: string
}

/**
 * Names the profile of the account `id` names as the profile page would: the name trimmed,
 * `name-required` when nothing is left, `name-too-long` past the `profile.name` field's length;
 * then, in the account's turn, written through its private region (`ProfileNames.rename`), so its
 * devices show it as any change of the profile; an account with no profile yet has no name to
 * set: `failed`, nothing written.
 */
export function renameAccount(
  ports: Pick<ConsolePorts, 'turns' | 'accounts' | 'names'>,
): (
  asker: ConsoleAsker,
  input: RenameInput,
) => ResultAsync<
  void,
  Refused<'name-required' | 'name-too-long' | 'account-gone' | 'failed'> | DataError
> {
  return (_asker, input) => {
    const identity = accountIdOf(input.id)

    if (identity === undefined) {
      return errAsync(refused('account-gone'))
    }

    const name = profileNameOf(input.name)

    if (name.isErr()) {
      return errAsync(refused(name.error))
    }

    return inAccountTurn(ports, identity, () =>
      ports.names
        .rename(identity, name.value)
        .andThen((renamed) =>
          renamed === 'renamed' ? okAsync(undefined) : errAsync(refused('failed')),
        ),
    )
  }
}
