import { fromDriverValue, type LocalDb } from '@workspace/data'
import { renderAccountMail } from '@workspace/email'
import { type SendEmailPayload, sendEmailPayload } from '@workspace/notifications'
import { z } from '@workspace/zod'

import queuedMailsStatement from './queued-mails.surql'

/** How long a spec waits for a mail its sign-up or resend started, which nobody awaits. */
const WAIT_MS = 5_000

/** How often a wait reads the queued mails again. */
const POLL_MS = 10

const queuedRow = z.object({ id: z.string(), payload: sendEmailPayload, created_at: z.date() })

/** A mail as the worker writes it: its one recipient, its subject, and its body as plain text and as HTML. */
export interface QueuedMail {
  readonly to: string
  readonly subject: string
  readonly text: string
  readonly html: string
}

/**
 * Every mail the gateway queued for the worker, oldest first: the `send.email` jobs of
 * `directory`, each written as the worker writes it (`renderAccountMail`). Nothing is sent
 * anywhere.
 */
export class Outbox {
  readonly #directory: LocalDb

  /** Reads the mails queued in `directory`. */
  constructor(directory: LocalDb) {
    this.#directory = directory
  }

  /** The payloads of the mails queued for the worker, oldest first. */
  async queued(): Promise<SendEmailPayload[]> {
    return (await this.#queuedRows()).map((row) => row.payload)
  }

  /** Every mail queued, oldest first, written as the worker writes it. */
  async sent(): Promise<QueuedMail[]> {
    return Promise.all(
      (await this.#queuedRows()).map(async (row) =>
        (await renderAccountMail(row.payload.mail, row.payload.link))._unsafeUnwrap(),
      ),
    )
  }

  /** The mails to `address` (as the gateway keeps it, in lower case), oldest first. */
  async to(address: string): Promise<QueuedMail[]> {
    return (await this.sent()).filter((mail) => mail.to === address.toLowerCase())
  }

  /** The mail to `address` after its first `seen`, once it was queued; fails after `timeoutMs`, naming no address. */
  async next(address: string, seen = 0, timeoutMs = WAIT_MS): Promise<QueuedMail> {
    const until = Date.now() + timeoutMs

    for (;;) {
      const mail = (await this.to(address))[seen]

      if (mail !== undefined) {
        return mail
      }

      if (Date.now() >= until) {
        throw new Error('no awaited mail was sent in time')
      }

      await new Promise((resolve) => setTimeout(resolve, POLL_MS))
    }
  }

  async #queuedRows(): Promise<Array<z.output<typeof queuedRow>>> {
    const [rows] = await this.#directory.db.query<[unknown[]]>(queuedMailsStatement)

    return rows.map((row) => queuedRow.parse(fromDriverValue(row)))
  }
}

/**
 * The token of the verification link a mail's text carries. Its failures are fixed texts: a test
 * runner prints them, and they name nothing of the mail, its address or its link.
 */
export function linkToken(mail: QueuedMail): string {
  const link = /https?:\/\/\S+/.exec(mail.text)?.[0]
  const url = link === undefined ? undefined : URL.parse(link)

  if (url === null) {
    throw new Error('the link of the mail cannot be read')
  }

  const token = url?.searchParams.get('token') ?? null

  if (token === null) {
    throw new Error('the mail carries no link with a token')
  }

  return token
}
