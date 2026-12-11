import type { ResultAsync } from 'neverthrow'

import type { DataError } from '@workspace/data'
import type { DeviceSessionId, IdentityId } from '@workspace/ids'

import type { EmailChanges } from '../../auth/account-links'
import type { AccountMails } from '../../auth/account-mails'
import type { AccountPasswords } from '../../auth/account-passwords'
import type { AccountTeardown } from '../../auth/account-teardown'
import type { AccountDepartures } from '../../auth/auth-handler'
import type { AuthSessions } from '../../auth/auth-sessions'
import type { KeyedTurns } from '../../keyed-turns'
import type { RequestLimits } from '../../limits/request-limits'
import type { AccountBans } from '../account-bans'
import type { AccountDirectory } from '../account-directory'
import type { AccountTwoFactors } from '../account-two-factors'
import type { ProfileNames } from '../profile-names'

/**
 * The sockets of accounts, as an operator's actions close them: every socket of a banned account,
 * every socket of a signed-out one, and what an ending of an account's sessions must close
 * (`mark` right before the ending, `closeEnded` once it committed: every socket the account held
 * when the action began and every socket of a session it ended). The closes never reject.
 */
export interface AccountSockets {
  mark(): number
  closeBanned(identity: IdentityId): Promise<void>
  closeRevoked(identity: IdentityId): Promise<void>
  closeEnded(
    identity: IdentityId,
    mark: number,
    sessions: readonly DeviceSessionId[],
  ): Promise<void>
}

/**
 * Sends an email its verification mail again, as a visitor asks it, at the gateway the
 * operator's call reached (`origin`), until the call's `signal` aborts.
 */
export type ResendVerification = (
  email: string,
  request: { readonly origin: string; readonly signal: AbortSignal },
) => ResultAsync<'sent', DataError>

/** Who asks an operator's action: the operator, and the call's client address, origin and signal. */
export interface ConsoleAsker {
  /** The operator whose call it is. */
  readonly operator: IdentityId
  /** The client address the call came from: an operator's mails count against it. */
  readonly from: string
  /** The origin the call reached, where a mail Better Auth sends is asked for. */
  readonly origin: string
  /** Aborts when the call does. */
  readonly signal: AbortSignal
}

/** The services an operator's actions run on: the console's ports. */
export interface ConsolePorts {
  /** The account an email signs in to, and the end of every session of an account. */
  readonly sessions: Pick<AuthSessions, 'revokeAll' | 'identityOf'>
  /** The platform's accounts as the console reads them. */
  readonly accounts: Pick<AccountDirectory, 'list' | 'read'>
  /** The bans of accounts: set with the end of every session, and lifted. */
  readonly bans: Pick<AccountBans, 'ban' | 'unban'>
  /**
   * The resets of accounts' second factors: the factor the card showed turned off, with every
   * passkey and the end of every session, in one step.
   */
  readonly twoFactors: Pick<AccountTwoFactors, 'reset'>
  /** The name of an account's profile, written through its private region. */
  readonly names: Pick<ProfileNames, 'rename'>
  /** The pending change of an account's email: the earlier one ended, a new one kept. */
  readonly emailChanges: Pick<EmailChanges, 'ask' | 'cancel'>
  /** The reset mail, asked of Better Auth on the server as the account's own request asks it. */
  readonly passwords: Pick<AccountPasswords, 'requestReset'>
  /**
   * The confirmation of a new email, the notice of a removed account, and the notice of a reset
   * second factor.
   */
  readonly mails: Pick<AccountMails, 'confirmEmail' | 'accountDeletedJob' | 'twoFactorRemovedJob'>
  /**
   * The mails each client address and each account may send: an operator's mails count against
   * its own address, and against the account's allowances as the account's own requests do.
   */
  readonly limits: Pick<RequestLimits, 'emailChangeMail' | 'resetMail' | 'verificationMail'>
  /**
   * The organisations a removed account leaves, in the turns of its memberships, as its own
   * deletion leaves them.
   */
  readonly departure: Pick<AccountDepartures, 'leave'>
  /** Whom the notice of a removed account goes to, and the removal of the account's own rows. */
  readonly teardown: Pick<AccountTeardown, 'addressee' | 'remove'>
  /** The sockets of accounts, closed once what ended their sessions committed. */
  readonly sockets: AccountSockets
  /**
   * One account's work, one turn at a time: the turns the auth mount's changes of an account take,
   * by its identity's key and by its email in lower case, so an operator's action never runs
   * beside them or beside another operator's action on the same account. An action that needs
   * the email takes the email's turn inside the identity's, never the other way round.
   */
  readonly turns: Pick<KeyedTurns<string>, 'run'>
  /** The resend of an account's verification mail. */
  readonly resendVerification: ResendVerification
}
