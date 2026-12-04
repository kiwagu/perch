import { queueAfterTransactionHook } from '@better-auth/core/context'
import { verifyJWT } from 'better-auth/crypto'
import { errAsync, okAsync, ResultAsync } from 'neverthrow'

import type { LocalDb } from '@workspace/data'
import { SUPPORTED_LOCALES } from '@workspace/i18n/translator'
import { idSchemas } from '@workspace/ids'
import { CONTRACT_ROUTES } from '@workspace/kernel'
import type { SendEmailPayload } from '@workspace/notifications'
import { z } from '@workspace/zod'

import type { MailQueue } from '../mail'

import type { MailFailure } from './account-addressee'
import { signVerificationToken, verificationKey } from './account-links'
import { accountLocale } from './account-locale'

/** The front's screen a verification link opens: it exchanges the link's token. */
export const VERIFY_EMAIL_PATH = CONTRACT_ROUTES['user.verify-email']

/** The account a verification mail goes to, as Better Auth hands it over. */
const mailedAccount = z.object({
  id: idSchemas.identity.schema,
  email: z.string(),
  name: z.string(),
  locale: z.enum(SUPPORTED_LOCALES),
})

export interface VerificationMailerOptions {
  /** Where the mail is queued for the worker. */
  readonly queue: MailQueue
  /** The directory, where the account's settings name its language once it has settings. */
  readonly directory: LocalDb
  /** The front's origin, with no trailing slash: the base of the link. */
  readonly publicUrl: string
  /** Better Auth's secret, from which the key of the link's token is derived. */
  readonly secret: string
}

/** The link a verification mail carries: the front's `user.verify-email` with the token. */
export const verificationLink = (publicUrl: string, token: string): string =>
  `${publicUrl}${VERIFY_EMAIL_PATH}?${new URLSearchParams({ token }).toString()}`

/** As much of Better Auth's own token as the mail's check needs: when it expires, in seconds. */
const expiring = z.object({ exp: z.number() })

const unreadToken: MailFailure = {
  code: 'mail:SEND_FAILED',
  message: 'the token of a verification mail could not be read',
}

const unreadAccount: MailFailure = {
  code: 'mail:SEND_FAILED',
  message: 'the account of a verification mail could not be read',
}

/**
 * The queued verification mail to the account Better Auth hands over. Its link's token names the
 * account the mail goes to beside Better Auth's own token (`signVerificationToken`), so the link
 * verifies that account alone, never another that holds the email later; the worker sends it only
 * while Better Auth's token is unexpired (its own `exp`, read here) and the account still has the email, unverified. An
 * account handed over without an id, an email, a name or a language it can be written in (a row
 * written before its language had a default) gets no mail in a guessed one; settings that could not
 * be read send nothing, rather than a mail in a language the account may have changed.
 */
function verificationPayload(
  options: VerificationMailerOptions,
  user: unknown,
  token: string,
): ResultAsync<SendEmailPayload, MailFailure> {
  const account = mailedAccount.safeParse(user)

  if (!account.success) {
    return errAsync(unreadAccount)
  }

  const { id, email, name, locale } = account.data

  return accountLocale(options.directory, id)
    .mapErr(
      (): MailFailure => ({
        code: 'mail:LOCALE_UNREADABLE',
        message: 'the language of a verification mail could not be read',
      }),
    )
    .andThen((settings) =>
      ResultAsync.fromSafePromise(
        Promise.all([
          signVerificationToken(
            { purpose: 'verify-email', identity: id, token },
            verificationKey(options.secret),
          ),
          verifyJWT(token, options.secret),
        ]),
      ).andThen(([linked, claims]) => {
        const expiry = expiring.safeParse(claims)

        return expiry.success
          ? okAsync<SendEmailPayload, MailFailure>({
              mail: { template: 'verification', to: email, name, locale: settings ?? locale },
              link: verificationLink(options.publicUrl, linked),
              check: { link: 'verification', identity: id, expiresAt: expiry.data.exp * 1000 },
              identity: id,
            })
          : errAsync(unreadToken)
      }),
    )
}

/**
 * Better Auth's `sendVerificationEmail`: it queues the mail for the worker and returns at once, so
 * a sign-up or a resend answers as soon whether a mail is queued or not. A sign-up calls it inside
 * Better Auth's transaction, so the mail is queued from the hook Better Auth runs once that
 * transaction ended (`queueAfterTransactionHook`), never before the account it goes to committed;
 * outside a transaction the hook runs at once. The mail speaks the account's language and links to
 * the front's own screen; Better Auth's `url`, the gateway's own verifying GET, is not used. A mail
 * that could not be read or queued is logged by its code, never with its address or token.
 */
export function verificationMailer(options: VerificationMailerOptions) {
  return (data: { readonly user: unknown; readonly token: string }): Promise<void> =>
    queueAfterTransactionHook(async () => {
      options.queue.enqueue('a verification mail', () =>
        verificationPayload(options, data.user, data.token),
      )
    })
}
