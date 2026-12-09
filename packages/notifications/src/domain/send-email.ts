import { type AccountMail, accountMail } from '@workspace/email'
import { idSchemas } from '@workspace/ids'
import type { JobKind } from '@workspace/jobs'
import { z } from '@workspace/zod'

import { type LinkCheck, linkCheck } from './link-check'

/**
 * What each mail links to: its check's link for a mail whose link carries a token, `plain` for a
 * notice whose link asks for a new password and carries none, nothing for a notice with no link.
 */
const LINKS: Readonly<Record<AccountMail['template'], LinkCheck['link'] | 'plain' | 'none'>> = {
  verification: 'verification',
  'reset-password': 'reset-password',
  'confirm-email': 'confirm-email',
  'delete-account': 'delete-account',
  invitation: 'invitation',
  'password-changed': 'plain',
  'two-factor-removed': 'plain',
  'email-changed': 'none',
  'account-deleted': 'none',
}

/**
 * A mail sent to an address, the lower layer: `mail` (which mail, to the address and in the
 * language chosen when it was queued, with the names it shows), `link` (the complete link the
 * queuing side built, its token in it), `check` (how its link is checked when it runs), and
 * `identity`, the account it is about, by which the account's teardown removes it. A mail with a
 * token in its link carries the link and its own link's check; a notice that asks for a new
 * password carries its link and no check; the others carry neither.
 */
export const sendEmailPayload = z
  .strictObject({
    mail: accountMail,
    link: z.string().min(1).optional(),
    check: linkCheck.optional(),
    identity: idSchemas.identity.schema.optional(),
  })
  .refine(
    ({ mail, link, check }) => {
      const wanted = LINKS[mail.template]

      if (wanted === 'none') {
        return link === undefined && check === undefined
      }

      if (wanted === 'plain') {
        return link !== undefined && check === undefined
      }

      return link !== undefined && check?.link === wanted
    },
    { error: 'the mail carries the wrong link or check for its template' },
  )

export type SendEmailPayload = z.output<typeof sendEmailPayload>

/**
 * The kind `send.email`: one mail to one address. It never reaches a feed, reads no preference and
 * cannot be turned off. Its link and its check carry tokens, cleared once the job finished.
 */
export const SEND_EMAIL: JobKind<SendEmailPayload> = {
  name: 'send.email',
  payload: sendEmailPayload,
}

/** The payload's fields that carry a token. */
export const SEND_EMAIL_TOKENS = [
  'link',
  'check',
] as const satisfies readonly (keyof SendEmailPayload)[]
