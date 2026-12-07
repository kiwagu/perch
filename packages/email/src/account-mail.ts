import { CONTRACT_ROLES } from '@workspace/kernel'
import { z } from '@workspace/zod'

const to = z.string().min(1)
/** The account's language as it was read; a language the mails are not written in writes none. */
const locale = z.string().min(1)
/** The account's own name, as it signed up: the greeting's. */
const name = z.string()

/**
 * One mail about an account, by its template, with every value it is written from but its link: the
 * address it goes to, the language it is written in, and the names it shows. The link travels
 * beside it (`renderAccountMail`'s second argument), since a link carries a token a mail queue
 * clears once the mail went, while the rest says which mail went where. The invitation's greets no
 * one and names the organisation and the role instead.
 */
export const accountMail = z.discriminatedUnion('template', [
  z.strictObject({ template: z.literal('verification'), to, locale, name }),
  z.strictObject({ template: z.literal('reset-password'), to, locale, name }),
  z.strictObject({ template: z.literal('confirm-email'), to, locale, name }),
  z.strictObject({ template: z.literal('delete-account'), to, locale, name }),
  z.strictObject({
    template: z.literal('invitation'),
    to,
    locale,
    organisation: z.string(),
    role: z.enum([CONTRACT_ROLES.member, CONTRACT_ROLES.admin]),
  }),
  z.strictObject({ template: z.literal('password-changed'), to, locale, name }),
  z.strictObject({ template: z.literal('two-factor-removed'), to, locale, name }),
  z.strictObject({ template: z.literal('email-changed'), to, locale, name }),
  z.strictObject({ template: z.literal('account-deleted'), to, locale, name }),
])

export type AccountMail = z.output<typeof accountMail>
