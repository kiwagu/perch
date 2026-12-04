import { okAsync, type ResultAsync } from 'neverthrow'

import type { LocalDb } from '@workspace/data'
import { renderAccountDeletedNotice, renderDeleteAccountMail } from '@workspace/email'
import type { IdentityId } from '@workspace/ids'
import { CONTRACT_ROUTES } from '@workspace/kernel'
import type { SendEmailPayload } from '@workspace/notifications'

import type { MailError, MailJobRow, MailMessage, MailPort, MailQueue } from '../mail'

import {
  type AccountAddressee,
  accountAddressee,
  addresseeFailure,
  type MailFailure,
} from './account-addressee'
import type { ChangeLink } from './account-links'
import type { DeletedAccount } from './account-teardown'
import type { AuthLog } from './auth-log'

/** The front's screen a reset link opens: it sets a new password with the link's token. */
export const RESET_PASSWORD_PATH = CONTRACT_ROUTES['user.reset-password']

/** The front's screen a confirmation link opens: it changes the email with the link's token. */
export const CONFIRM_EMAIL_PATH = CONTRACT_ROUTES['user.confirm-email']

/** The front's screen a deletion link opens: its button deletes the account with the link's token. */
export const DELETE_ACCOUNT_PATH = CONTRACT_ROUTES['user.delete-account']

/**
 * The front's screen that asks for a reset mail, which the notices of a changed password and of a
 * reset second factor link to.
 */
export const FORGOT_PASSWORD_PATH = CONTRACT_ROUTES['user.forgot-password']

/** A route of the contract: the front serves a screen there. */
export type FrontRoute = (typeof CONTRACT_ROUTES)[keyof typeof CONTRACT_ROUTES]

/** The link to the front's route `path` carrying `token`. */
export const tokenLink = (publicUrl: string, path: FrontRoute, token: string): string =>
  `${publicUrl}${path}?${new URLSearchParams({ token }).toString()}`

export interface AccountMailsOptions {
  /** Where the notices go that are not queued yet. */
  readonly mail: MailPort
  /** Where the mails with a link are queued for the worker. */
  readonly queue: MailQueue
  /** The directory: the account's email, name and language, and its settings' language. */
  readonly directory: LocalDb
  /** The front's origin, with no trailing slash: the base of every link. */
  readonly publicUrl: string
  /** Hears a mail that did not go out, by its code; the request was answered already. */
  readonly log: AuthLog
}

/**
 * The mails about an account that the gateway sends itself: the reset mail, the confirmation of a
 * new email, the deletion mail, and the notices of a changed password, of a second factor an
 * operator reset, of a changed email and of a deleted account. The reset mail and the confirmation
 * are queued for the worker (`MailQueue`), the others sent. Each starts at once and returns, so the
 * request that asked for it never waits for it. Each speaks the account's language: the one its settings name once it has settings, the
 * one it signed up in before; settings that could not be read send nothing
 * (`mail:LOCALE_UNREADABLE`), never a mail in a guessed language. The notice of a deleted account
 * is written from what was read before the account went, and reads nothing. A mail that could not
 * be read, written or sent is logged by its code, never with its address, its name or its link.
 */
export class AccountMails {
  readonly #options: AccountMailsOptions

  constructor(options: AccountMailsOptions) {
    this.#options = options
  }

  /**
   * Queues the mail with the reset link carrying `token`, to `identity`'s email; the worker checks
   * the link is still the account's newest when it sends it.
   */
  resetPassword(identity: IdentityId, token: string): void {
    this.#queue('a reset mail', identity, (account) => ({
      mail: {
        template: 'reset-password',
        to: account.email,
        name: account.name,
        locale: account.locale,
      },
      link: tokenLink(this.#options.publicUrl, RESET_PASSWORD_PATH, token),
      check: { link: 'reset-password', identity, token },
      identity,
    }))
  }

  /**
   * Queues the mail to `newEmail` whose link, carrying the token of `link`, makes it `identity`'s
   * email; the worker checks the change is still pending when it sends it.
   */
  confirmEmail(identity: IdentityId, newEmail: string, link: ChangeLink): void {
    this.#queue('a confirmation mail', identity, (account) => ({
      mail: { template: 'confirm-email', to: newEmail, name: account.name, locale: account.locale },
      link: tokenLink(this.#options.publicUrl, CONFIRM_EMAIL_PATH, link.token),
      check: { link: 'confirm-email', identity, jti: link.jti },
      identity,
    }))
  }

  /**
   * The job of the notice to `identity`'s email that its password changed, linking to asking for a
   * new one, for the transaction of the change: none, logged by its code, when the account could not
   * be read.
   */
  passwordChangedJob(identity: IdentityId): Promise<MailJobRow | undefined> {
    return this.#job('a password-changed notice', identity, (account) => ({
      mail: {
        template: 'password-changed',
        to: account.email,
        name: account.name,
        locale: account.locale,
      },
      link: `${this.#options.publicUrl}${FORGOT_PASSWORD_PATH}`,
      identity,
    }))
  }

  /**
   * The job of the notice to `identity`'s email that an operator turned its second factor off and
   * removed its passkeys, linking to asking for a new password, for the reset's transaction.
   */
  twoFactorRemovedJob(identity: IdentityId): Promise<MailJobRow | undefined> {
    return this.#job('a two-factor-removed notice', identity, (account) => ({
      mail: {
        template: 'two-factor-removed',
        to: account.email,
        name: account.name,
        locale: account.locale,
      },
      link: `${this.#options.publicUrl}${FORGOT_PASSWORD_PATH}`,
      identity,
    }))
  }

  /**
   * The job of the notice to `oldEmail`, the email `identity` has until the move, that its email
   * changed, for the move's transaction. It is written from the old email, the account's name and
   * language alone: nothing of the new email reaches it.
   */
  emailChangedJob(identity: IdentityId, oldEmail: string): Promise<MailJobRow | undefined> {
    return this.#job('an email-changed notice', identity, (account) => ({
      mail: { template: 'email-changed', to: oldEmail, name: account.name, locale: account.locale },
      identity,
    }))
  }

  /** The mail to `identity`'s email whose link, carrying `token`, opens the deletion screen. */
  deleteAccount(identity: IdentityId, token: string): void {
    this.#start(identity, 'a deletion mail', (account) =>
      renderDeleteAccountMail({
        to: account.email,
        name: account.name,
        link: tokenLink(this.#options.publicUrl, DELETE_ACCOUNT_PATH, token),
        locale: account.locale,
      }),
    )
  }

  /**
   * The notice to the email a deleted account had, written from `to`, which was read while the
   * account existed: nothing is read now, as nothing of the account is left.
   */
  accountDeleted(to: DeletedAccount): void {
    this.#send('an account-deleted notice', okAsync(to), (account) =>
      renderAccountDeletedNotice({ to: account.email, name: account.name, locale: account.locale }),
    )
  }

  /**
   * Reads the account, then drafts its mail's job as `payload` writes it from the account; an
   * account that could not be read drafts none, logged by its code.
   */
  async #job(
    what: string,
    identity: IdentityId,
    payload: (account: AccountAddressee) => SendEmailPayload,
  ): Promise<MailJobRow | undefined> {
    const { directory, log, queue } = this.#options

    return accountAddressee(directory, identity)
      .mapErr(addresseeFailure)
      .match(
        (account) => queue.job(what, payload(account)),
        (failure) => {
          log.error({ code: failure.code }, `${what} was not queued`)

          return undefined
        },
      )
  }

  /**
   * Reads the account, then queues its mail as `payload` writes it from the account, both after the
   * caller returned (`MailQueue.enqueue`).
   */
  #queue(
    what: string,
    identity: IdentityId,
    payload: (account: AccountAddressee) => SendEmailPayload,
  ): void {
    const { directory, queue } = this.#options

    queue.enqueue(what, () =>
      accountAddressee(directory, identity).mapErr(addresseeFailure).map(payload),
    )
  }

  /** Reads the account, then writes and sends its mail (`#send`). */
  #start(
    identity: IdentityId,
    what: string,
    write: (account: AccountAddressee) => ResultAsync<MailMessage, MailFailure>,
  ): void {
    this.#send(
      what,
      accountAddressee(this.#options.directory, identity).mapErr(addresseeFailure),
      write,
    )
  }

  /** Writes the mail to `account` with `write` and sends it, logging any failure by code. */
  #send(
    what: string,
    account: ResultAsync<AccountAddressee, MailFailure>,
    write: (account: AccountAddressee) => ResultAsync<MailMessage, MailFailure>,
  ): void {
    const { log, mail } = this.#options

    void account
      .andThen(write)
      .andThen((message) => mail.send(message).mapErr((error: MailError): MailFailure => error))
      .match(
        () => undefined,
        (error) => log.error({ code: error.code }, `${what} did not go out`),
      )
      .catch(() => log.error({ code: 'mail:SEND_FAILED' }, `${what} failed`))
  }
}
