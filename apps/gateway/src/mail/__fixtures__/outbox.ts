import { okAsync, type ResultAsync } from 'neverthrow'

import { fromDriverValue, type LocalDb } from '@workspace/data'
import { renderAccountMail } from '@workspace/email'
import { type SendEmailPayload, sendEmailPayload } from '@workspace/notifications'
import { z } from '@workspace/zod'

import type { MailError, MailMessage, MailPort } from '../mail.port'

import queuedMailsStatement from './queued-mails.surql'

/** How long a spec waits for a mail its sign-up or resend started, which nobody awaits. */
const WAIT_MS = 5_000

/** How often a wait reads the queued mails again. */
const POLL_MS = 10

const queuedRow = z.object({ id: z.string(), payload: sendEmailPayload, created_at: z.date() })

/** A mail as the outbox keeps it: when it came, and the mail. */
interface Kept {
  readonly at: number
  readonly mail: MailMessage
}

/**
 * Every mail the gateway sent or queued, oldest first: the mails handed to its mail port, kept in
 * memory, and the `send.email` jobs it queued in `directory` for the worker, each written as the
 * worker writes it (`renderAccountMail`). Nothing is sent anywhere.
 */
export class Outbox implements MailPort {
  readonly #directory: () => LocalDb
  readonly #sent: Kept[] = []

  /**
   * Reads the mails queued in `directory`; a fixture that hands the outbox to a gateway root before
   * the root opened its directory passes it as a function.
   */
  constructor(directory: LocalDb | (() => LocalDb)) {
    this.#directory = typeof directory === 'function' ? directory : () => directory
  }

  send(message: MailMessage): ResultAsync<void, MailError> {
    this.#sent.push({ at: Date.now(), mail: message })

    return okAsync(undefined)
  }

  /** The payloads of the mails queued for the worker, oldest first. */
  async queued(): Promise<SendEmailPayload[]> {
    return (await this.#queuedRows()).map((row) => row.payload)
  }

  /** Every mail, sent or queued, oldest first. */
  async sent(): Promise<MailMessage[]> {
    const queued = await Promise.all(
      (await this.#queuedRows()).map(async (row) => ({
        at: row.created_at.getTime(),
        mail: (await renderAccountMail(row.payload.mail, row.payload.link))._unsafeUnwrap(),
      })),
    )

    return [...this.#sent, ...queued].sort((a, b) => a.at - b.at).map((kept) => kept.mail)
  }

  /** The mails to `address` (as the gateway keeps it, in lower case), oldest first. */
  async to(address: string): Promise<MailMessage[]> {
    return (await this.sent()).filter((mail) => mail.to === address.toLowerCase())
  }

  /** The mail to `address` after its first `seen`, once it was sent or queued; fails after `timeoutMs`, naming no address. */
  async next(address: string, seen = 0, timeoutMs = WAIT_MS): Promise<MailMessage> {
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
    const [rows] = await this.#directory().db.query<[unknown[]]>(queuedMailsStatement)

    return rows.map((row) => queuedRow.parse(fromDriverValue(row)))
  }
}

/**
 * The token of the verification link a mail's text carries. Its failures are fixed texts: a test
 * runner prints them, and they name nothing of the mail, its address or its link.
 */
export function linkToken(mail: MailMessage): string {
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
