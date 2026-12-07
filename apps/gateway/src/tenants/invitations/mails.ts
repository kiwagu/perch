import type { ResultAsync } from 'neverthrow'

import type { DataError, LocalDb } from '@workspace/data'
import { DEFAULT_LOCALE, type Locale } from '@workspace/i18n/translator'
import type { SendEmailPayload } from '@workspace/notifications'

import { accountAddressee, addresseeFailure, type MailFailure } from '../../auth/account-addressee'
import { identityByEmail } from '../../auth/identity-by-email'
import type { MailQueue } from '../../mail'

import type { InvitationMailer } from './mailer'

export interface InvitationMailsOptions {
  /** Where the mail is queued for the worker. */
  readonly queue: MailQueue
  /** The directory: the account an email belongs to, if any, and the language of an account. */
  readonly directory: LocalDb
  /**
   * The default language of the organisation `key`, from its own settings: none when it names
   * none, a failure when it could not be read.
   */
  readonly organisationLocale: (key: string) => ResultAsync<Locale | undefined, DataError>
  /** The link to the front's invitation screen carrying `token`. */
  readonly link: (token: string) => string
}

/**
 * The mail of an invitation, queued for the worker, which sends it while the invitation is still
 * kept with its token. It starts at once and returns, so the request that asked for it never waits
 * for it. It speaks the recipient's language: the one the settings of the account with the invited
 * email name, or the one that account signed up in before it has settings; an email with no account
 * gets its organisation's default language, else English, whoever invited it. A language that could
 * not be read queues nothing (`mail:LOCALE_UNREADABLE`), and an account that vanished between the
 * two reads queues nothing either (`mail:SEND_FAILED`), never a mail in a guessed language. The
 * mail greets no one by name and names no inviter. A mail that could not be read or queued is
 * logged by its code, never with its address, its organisation or its link.
 */
export class InvitationMails implements InvitationMailer {
  readonly #options: InvitationMailsOptions

  constructor(options: InvitationMailsOptions) {
    this.#options = options
  }

  /** Starts queuing the mail of the invitation (`#language`, then the queue). */
  invite({
    invitation,
    email,
    organisation,
    role,
    token,
    key,
  }: Parameters<InvitationMailer['invite']>[0]): void {
    const { link, queue } = this.#options

    queue.enqueue('an invitation mail', () =>
      this.#language(email, key).map(
        (locale): SendEmailPayload => ({
          mail: { template: 'invitation', to: email, locale, organisation, role },
          link: link(token),
          check: { link: 'invitation', invitation, token },
        }),
      ),
    )
  }

  /**
   * The language the mail is written in: the account with `email`'s, or, when no account has it,
   * the default of the organisation `key`, else English.
   */
  #language(email: string, key: string): ResultAsync<Locale, MailFailure> {
    const { directory, organisationLocale } = this.#options

    return identityByEmail(directory, email)
      .mapErr(
        (): MailFailure => ({
          code: 'mail:SEND_FAILED',
          message: 'the account of an invitation mail could not be read',
        }),
      )
      .andThen((found) =>
        found === undefined
          ? organisationLocale(key)
              .map((locale) => locale ?? DEFAULT_LOCALE)
              .mapErr(
                (): MailFailure => ({
                  code: 'mail:LOCALE_UNREADABLE',
                  message: "the default language of an invitation's organisation could not be read",
                }),
              )
          : accountAddressee(directory, found.id)
              .map((addressee) => addressee.locale)
              .mapErr(addresseeFailure),
      )
  }
}
