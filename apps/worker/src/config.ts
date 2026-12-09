import { z } from '@workspace/zod'

/**
 * Whether the host of an smtp:// or smtps:// address names a mail server by a domain name or an
 * IP address. The URL standard keeps the host of such an address opaque, so a NUL byte written
 * `%00` or an escaped slash passes it, while the mail library reads the host the way a web
 * address's host is read and refuses one that does not parse so, with an error that carries the
 * whole address, the password with it. An address that does not parse at all is left to the
 * address check.
 */
function namesMailServer(url: string): boolean {
  if (!URL.canParse(url)) {
    return true
  }

  const { host, hostname } = new URL(url)

  return hostname === '' || URL.canParse(`http://${host}`)
}

/** The worker's environment, parsed once at startup. */
export const workerConfig = z.object({
  /**
   * The database's WebSocket endpoint, such as `ws://127.0.0.1:8000/rpc`. The worker holds one
   * connection to the directory; its endings are transactions, which the SDK runs only over
   * WebSocket.
   */
  SURREAL_URL: z.url({
    protocol: /^wss?$/,
    error: 'must be a ws:// or wss:// address: the worker holds one WebSocket to the directory',
  }),
  /**
   * The worker's own user of the `directory` database alone, with a role that reads and writes its
   * data: not the gateway's user and not root.
   */
  WORKER_SURREAL_USER: z.string().min(1),
  WORKER_SURREAL_PASS: z.string().min(1),
  /**
   * The SMTP server the worker sends the account mails through, such as `smtp://127.0.0.1:1025`
   * (a stand's MailDev) or `smtps://user:password@smtp.example.test:465`. Required: the account
   * mails go out through it, and the worker checks the server at start. It carries no query
   * string or fragment: the mail library reads a query parameter as an option of its transport,
   * over the worker's own waits and its silence (`?logger=true` would log every address).
   */
  WORKER_SMTP_URL: z
    .url({
      protocol: /^smtps?$/,
      error: 'must be the smtp:// or smtps:// address of the mail server',
    })
    .refine((url) => !/[?#]/.test(url), {
      error: 'must carry no query string or fragment: the mail library reads them as its options',
    })
    .refine(namesMailServer, {
      error: 'must name the mail server by a domain name or an IP address',
    }),
  /** The From of every mail the worker sends, such as `Perch <no-reply@example.test>`. */
  WORKER_MAIL_FROM: z.string().regex(/^([^<>]+ <[^<>@\s]+@[^<>@\s]+>|[^<>@\s]+@[^<>@\s]+)$/, {
    error: 'must be an address, such as Perch <no-reply@example.test>',
  }),
  LOG_LEVEL: z.string().optional(),
})

export type WorkerConfig = z.output<typeof workerConfig>
