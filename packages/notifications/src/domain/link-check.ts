import { idSchemas } from '@workspace/ids'
import { z } from '@workspace/zod'

const identity = idSchemas.identity.schema

/**
 * How a queued link mail tells, when it runs, whether its link still works, one check per link: a
 * mail whose link died meanwhile (spent, replaced, expired, its account gone or verified) is not
 * sent. Each names what its link is stored under and what it must still hold: a verification its
 * account and the token's expiry (ms since the epoch), a reset its token, a change of the email and a
 * deletion the account and the pending row's `jti`, an invitation its id and token. These carry
 * tokens, so a queue clears them once the mail went.
 */
export const linkCheck = z.discriminatedUnion('link', [
  z.strictObject({
    link: z.literal('verification'),
    identity,
    expiresAt: z.number().int(),
  }),
  z.strictObject({
    link: z.literal('reset-password'),
    identity,
    token: z.string().min(1),
  }),
  z.strictObject({
    link: z.literal('confirm-email'),
    identity,
    jti: z.string().min(1),
  }),
  z.strictObject({
    link: z.literal('delete-account'),
    identity,
    jti: z.string().min(1),
  }),
  z.strictObject({
    link: z.literal('invitation'),
    invitation: z.string().min(1),
    token: z.string().min(1),
  }),
])

export type LinkCheck = z.output<typeof linkCheck>

/** What a check reads of a link, as it is when the mail runs: none when it is gone. */
export type LinkState =
  | {
      readonly link: 'verification'
      /** The account the link names: its email and whether it is verified. */
      readonly account: { readonly email: string; readonly verified: boolean } | undefined
    }
  | {
      readonly link: 'reset-password' | 'confirm-email' | 'delete-account'
      /** The pending row the link is kept under: what it holds and when it expires. */
      readonly row: { readonly value: string; readonly expiresAt: number } | undefined
    }
  | {
      readonly link: 'invitation'
      /** The invitation: its token and when it expires. */
      readonly invitation: { readonly token: string; readonly expiresAt: number } | undefined
    }
