import { errAsync, ResultAsync } from 'neverthrow'

import type { DataError } from '@workspace/data'

import type { DeletedAccount } from '../../auth/account-teardown'
import type { MailJobRow } from '../../mail'
import { type Refused, refused } from '../console-refusal'
import { accountIdOf } from '../domain/account-id.rule'
import { isOwnAccount } from '../domain/own-account.rule'

import { inAccountTurn } from './account-turn.policy'
import type { ConsoleAsker, ConsolePorts } from './console.port'

/** What an operator removes an account with: its id. */
export interface RemoveInput {
  readonly id: string
}

/**
 * Removes the account `id` names as its own deletion does, without the mailed link. The
 * operator's own account is refused `own-account` before its turn is asked for and before anything
 * is read. In the account's turn, where it is read again (`account-gone` once removed), it leaves
 * its organisations in their turns (`departure`), whose check decides: the only admin of an
 * organisation with other members is refused `last-admin` with nothing changed. Only once the
 * departure is allowed, and before it writes anything, whom the notice goes to is read while the
 * account exists (a read that fails stops it before any session ends), every session of the
 * account ends and every socket of it closes with 4001; then it leaves its organisations (one it
 * alone belongs to goes with it), its own rows are removed with the notice queued in the same
 * transaction, and its sockets close with 4001 once more, as a device may have signed in
 * meanwhile. A removal that failed part way is completed by asking for it again: what was done
 * stays done, and the rest runs.
 */
export function removeAccount(
  ports: Pick<
    ConsolePorts,
    'turns' | 'accounts' | 'departure' | 'teardown' | 'mails' | 'sessions' | 'sockets'
  >,
): (
  asker: ConsoleAsker,
  input: RemoveInput,
) => ResultAsync<void, Refused<'last-admin' | 'own-account' | 'account-gone'> | DataError> {
  return (asker, input) => {
    const identity = accountIdOf(input.id)

    if (identity === undefined) {
      return errAsync(refused('account-gone'))
    }

    if (isOwnAccount(asker.operator, identity)) {
      return errAsync(refused('own-account'))
    }

    /** Closes every socket of the account with 4001; the closes never reject. */
    const closed = () => ResultAsync.fromSafePromise(ports.sockets.closeRevoked(identity))

    return inAccountTurn(ports, identity, () => {
      // The notice of the deletion, drafted from whom was read while the account existed, is
      // queued in the teardown's transaction.
      const drafted = Promise.withResolvers<MailJobRow | undefined>()

      return ports.departure
        .leave<DeletedAccount, never>(identity, {
          before: () =>
            ports.teardown
              .addressee(identity)
              .map((addressee) => {
                drafted.resolve(ports.mails.accountDeletedJob(addressee))

                return addressee
              })
              .andThen((addressee) => ports.sessions.revokeAll(identity).map(() => addressee))
              .andThen((addressee) => closed().map(() => addressee)),
          after: () =>
            ResultAsync.fromSafePromise(drafted.promise)
              .andThen((notice) => ports.teardown.remove(identity, notice))
              .andThen(closed),
        })
        .map(() => undefined)
        .mapErr((error) => ('kind' in error ? refused(error.code) : error))
    })
  }
}
