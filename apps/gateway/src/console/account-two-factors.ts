import { err, ok, type Result, type ResultAsync } from 'neverthrow'

import { type DataError, dataError, fromDriverValue, type LocalDb } from '@workspace/data'
import type { DeviceSessionId, IdentityId } from '@workspace/ids'
import type { Clock } from '@workspace/replica'
import { z } from '@workspace/zod'

import { toMarkedSessions } from '../auth/auth-sessions'
import { writing } from '../auth/device-session-rows'
import type { MailJobRow } from '../mail'

import accountTwoFactorResetStatement from './surql/account-two-factor-reset.surql'

export interface AccountTwoFactorsOptions {
  /** The directory database, opened as the gateway's namespace user. */
  readonly directory: LocalDb
  /** The moment a reset ends the account's sessions at. */
  readonly clock: Clock
}

/**
 * What a reset did: the factor the card showed is off and everything it removes is gone, with the
 * sessions it ended (`reset`); the account's factor is off or is another one, and nothing changed
 * (`changed`); or no account has the identity (`gone`).
 */
export type ResetOutcome =
  | { readonly kind: 'reset'; readonly ended: readonly DeviceSessionId[] }
  | { readonly kind: 'changed' }
  | { readonly kind: 'gone' }

const answer = z.object({ outcome: z.enum(['reset', 'changed', 'gone']), ended: z.unknown() })

/** What the reset answers: its statement's value, the last answer but the commit's. */
function outcomeOf(results: readonly unknown[]): Result<ResetOutcome, DataError> {
  const parsed = answer.safeParse(fromDriverValue(results.at(-2)))

  if (!parsed.success) {
    return err(dataError('data:QUERY_FAILED', 'a reset of a second factor has an unknown shape'))
  }

  const { outcome, ended } = parsed.data

  return outcome === 'reset'
    ? toMarkedSessions(ended).map((sessions): ResetOutcome => ({ kind: 'reset', ended: sessions }))
    : ok({ kind: outcome })
}

/**
 * The resets of accounts' second factors the platform's operators make, written in the directory
 * as the namespace user, each in one transaction: the check that the factor is the one the
 * operator's card showed, and everything the reset removes and ends, in the same step. Closing the
 * account's open sockets are its caller's, after the reset committed; the notice's job commits
 * with the reset. Nothing here
 * takes an account's turn: the caller does.
 */
export class AccountTwoFactors {
  readonly #directory: LocalDb
  readonly #clock: Clock

  constructor(options: AccountTwoFactorsOptions) {
    this.#directory = options.directory
    this.#clock = options.clock
  }

  /**
   * Turns the second factor of `identity` off, while it is on and its two-factor row has the key
   * `factor` (a text of another form names none):
   * its key and backup codes, every passkey and pending registration of one, its pending
   * two-factor challenges, and every session not ended already, ended now (a live one with
   * `revoked` as its reason, an expired one at its expiry with the reason it had), which the answer
   * names; `notice`, the job of the notice of the reset, is queued with it.
   */
  reset(
    identity: IdentityId,
    factor: string,
    notice?: MailJobRow,
  ): ResultAsync<ResetOutcome, DataError> {
    return writing(
      this.#directory.db
        .query<unknown[]>(accountTwoFactorResetStatement, {
          identity,
          factor,
          now: new Date(this.#clock.now()),
          job: notice,
        })
        .retry(),
      `the second factor of ${identity} could not be reset`,
    ).andThen(outcomeOf)
  }
}
