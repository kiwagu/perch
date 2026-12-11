/**
 * A valid input of each procedure of the request-reply entry, on a fresh target of the stand, for
 * the specs that hold the procedures to the platform's actions: a destructive action asked of an
 * account made for it alone (a rename of an account with a profile, a resend to an unverified
 * account, a reset of a second factor that is on), so each call is done; and the procedures that
 * declare `failed`, a code the platform keeps as the client's catch-all, with why.
 */

import { factorOf } from './platform-factor'
import type { Stand } from './stand'

/** What a procedure's input holds. */
export type Input = Readonly<Record<string, unknown>>

/** How a procedure is asked validly: its input, and, for one past a limit, the next of its calls. */
export interface ProcedureSetup {
  /** A valid input on a fresh target. */
  readonly valid: (stand: Stand) => Promise<Input>
  /** The `n`th call after `input` on the same target, where a call must differ from the one before. */
  readonly again?: (input: Input, n: number) => Input
}

/** An account made for this call alone, named by its id. */
const onAccount = async (stand: Stand): Promise<Input> => ({ id: (await stand.account()).identity })

/** A fresh address no account holds. */
const freshEmail = (n: number) => `changed-${n}-${crypto.randomUUID()}@example.test`

export const PROCEDURE_SETUPS: Readonly<Record<string, ProcedureSetup>> = {
  'accounts.list': { valid: async () => ({ q: '', page: 1, size: 25 }) },
  'accounts.read': { valid: onAccount },
  // An account that never signed in has no profile to carry a name.
  'accounts.rename': {
    valid: async (stand) => {
      const target = await stand.account()

      await stand.profile(target)

      return { id: target.identity, name: 'Renamed' }
    },
  },
  'accounts.change-email': {
    valid: async (stand) => ({ ...(await onAccount(stand)), email: freshEmail(0) }),
    again: (input, n) => ({ ...input, email: freshEmail(n) }),
  },
  'accounts.ban': { valid: async (stand) => ({ ...(await onAccount(stand)), reason: 'probe' }) },
  'accounts.unban': { valid: onAccount },
  'accounts.revoke-sessions': { valid: onAccount },
  // The target's second factor is on, and `factor` names it as the card shows it.
  'accounts.remove-two-factor': {
    valid: async (stand) => {
      const target = await stand.account()

      return { id: target.identity, ...(await factorOf(stand, target)) }
    },
  },
  'accounts.send-reset': { valid: onAccount },
  // A verified account needs no mail again.
  'accounts.resend-verification': {
    valid: async (stand) => ({ id: (await stand.unverified()).identity }),
  },
  'accounts.remove': { valid: onAccount },
}

/**
 * The procedures that declare `failed` besides the platform's codes, with why their use case
 * answers it.
 */
export const FAILED_DECLARED: Readonly<Record<string, string>> = {
  'accounts.rename': 'an account with no profile has no name to set',
}
