/**
 * The one mapping from a local stand's values to its gateway's and its worker's settings. The
 * mcproc manifest's gateway apps (through `cli.ts`), its worker apps (through
 * `scripts/stand-worker/cli.ts`) and the root `bun run dev` (`scripts/dev/`) define the stand's
 * database users with `operatorSettings`, start the gateway with `gatewaySettings` and the worker
 * with `workerSettings`, so the pm2 stand and the Bun dev scripts cannot drift apart.
 */

import { wsRpcUrl } from '@workspace/data/engines/remote'
import { z } from '@workspace/zod'

const port = z.coerce
  .number({ error: 'must be a port number' })
  .int({ error: 'must be a port number' })
  .min(1, { error: 'must be a port number, 1-65535' })
  .max(65535, { error: 'must be a port number, 1-65535' })

/**
 * What a stand's gateway and worker are set up from: the ports of the stand's SurrealDB, of the
 * gateway itself, of the stand's front (Caddy) and of the SMTP of its MailDev, all on this host, and
 * the From of every mail and the Better Auth secret of the local stands. The gateway takes the
 * database, its port, the front and the secret; the worker the database, the SMTP and the From.
 */
export const standSchema = z.object({
  surreal: port,
  gateway: port,
  front: port,
  smtp: port,
  mailFrom: z.string().min(1, { error: 'must not be empty' }),
  authSecret: z.string().min(1, { error: 'must not be empty' }),
})

export type Stand = z.output<typeof standSchema>

/** The name each of a stand's values goes by somewhere else: a manifest var, a flag. */
export type StandNames = Readonly<Record<keyof Stand, string>>

/** The stands' SurrealDB root, as the manifest's SurrealDB apps start it: the operator's account. */
const STAND_ROOT = { user: 'root', pass: 'root' } as const

/** The gateway's namespace user that `scripts/stand-operator.surql` defines on a stand. */
const STAND_GATEWAY = { user: 'gateway', pass: 'gateway-stand-password' } as const

/** The worker's user of the directory that `scripts/stand-operator.surql` defines on a stand. */
const STAND_WORKER = { user: 'worker', pass: 'worker-stand-password' } as const

/** What the stand operator (`scripts/stand-operator.ts`) reads. */
export type OperatorSettings = Readonly<
  Record<'SURREAL_URL' | 'SURREAL_USER' | 'SURREAL_PASS', string>
>

/** The variables of the gateway's configuration (`apps/gateway/src/config.ts`) a stand sets. */
export const GATEWAY_SETTINGS = [
  'SURREAL_URL',
  'GATEWAY_PORT',
  'GATEWAY_SURREAL_USER',
  'GATEWAY_SURREAL_PASS',
  'GATEWAY_AUTH_SECRET',
  'GATEWAY_PUBLIC_URL',
] as const

export type GatewaySettings = Readonly<Record<(typeof GATEWAY_SETTINGS)[number], string>>

/**
 * The variables of the worker's configuration (`apps/worker/src/config.ts`) a stand sets, and its
 * logging: the e2e launcher reads the worker's `worker ready` line, an `info` line of its JSON log,
 * so a stand's worker logs JSON at `info` whatever the environment that starts it says.
 */
/** The values of a stand its gateway is set up from. */
export type GatewayStand = Pick<Stand, 'surreal' | 'gateway' | 'front' | 'authSecret'>

/** The values of a stand its worker is set up from. */
export type WorkerStand = Pick<Stand, 'surreal' | 'smtp' | 'mailFrom'>

/** Every variable `workerSettings` sets; each is declared to turbo too. */
export const WORKER_SETTINGS = [
  'SURREAL_URL',
  'WORKER_SURREAL_USER',
  'WORKER_SURREAL_PASS',
  'WORKER_SMTP_URL',
  'WORKER_MAIL_FROM',
  'LOG_FORMAT',
  'LOG_LEVEL',
] as const

export type WorkerSettings = Readonly<Record<(typeof WORKER_SETTINGS)[number], string>>

/**
 * The WebSocket endpoint of the stand's SurrealDB, which the operator, the gateway and the worker
 * open.
 */
const surrealEndpoint = (stand: Pick<Stand, 'surreal'>): string =>
  wsRpcUrl(`http://127.0.0.1:${stand.surreal}`)

/** The operator's settings: the stand's SurrealDB as its root. */
export function operatorSettings(stand: Pick<Stand, 'surreal'>): OperatorSettings {
  return {
    SURREAL_URL: surrealEndpoint(stand),
    SURREAL_USER: STAND_ROOT.user,
    SURREAL_PASS: STAND_ROOT.pass,
  }
}

/** The gateway's settings on the stand: its database user, its front, its mail server. */
export function gatewaySettings(stand: GatewayStand): GatewaySettings {
  return {
    SURREAL_URL: surrealEndpoint(stand),
    GATEWAY_PORT: String(stand.gateway),
    GATEWAY_SURREAL_USER: STAND_GATEWAY.user,
    GATEWAY_SURREAL_PASS: STAND_GATEWAY.pass,
    GATEWAY_AUTH_SECRET: stand.authSecret,
    GATEWAY_PUBLIC_URL: `https://localhost:${stand.front}`,
  }
}

/** The worker's settings on the stand: its database user on the stand's SurrealDB, its logging. */
export function workerSettings(stand: WorkerStand): WorkerSettings {
  return {
    SURREAL_URL: surrealEndpoint(stand),
    WORKER_SURREAL_USER: STAND_WORKER.user,
    WORKER_SURREAL_PASS: STAND_WORKER.pass,
    WORKER_SMTP_URL: `smtp://127.0.0.1:${stand.smtp}`,
    WORKER_MAIL_FROM: stand.mailFrom,
    LOG_FORMAT: 'json',
    LOG_LEVEL: 'info',
  }
}

const isStandKey = (
  key: PropertyKey | undefined,
  names: Readonly<Partial<Record<keyof Stand, string>>>,
): key is keyof Stand => typeof key === 'string' && Object.hasOwn(names, key)

/**
 * The values of a stand `names` names, read from named values (`lookUp` answers a name, `undefined`
 * when it has none): those values, or one problem per value that is missing or wrong, each naming
 * the value by its name. Only the values `names` names are read: a gateway reads its own, a worker
 * its own, `bun run dev` all of them.
 */
export function standFrom<K extends keyof Stand>(
  names: Readonly<Record<K, string>>,
  lookUp: (name: string) => unknown,
): { stand: Pick<Stand, K> } | { problems: string[] } {
  const entries: Array<[string, string]> = Object.entries(names)
  const parsed = standSchema
    .partial()
    .safeParse(Object.fromEntries(entries.map(([key, name]) => [key, lookUp(name)])))
  // The schema takes a value left out: a missing one is told as missing, in the order named.
  const problems = [
    ...entries
      .filter(([, name]) => lookUp(name) === undefined)
      .map(([, name]) => `${name}: is missing`),
    ...(parsed.success
      ? []
      : parsed.error.issues.map((issue) => {
          const [key] = issue.path
          const named: Readonly<Partial<Record<keyof Stand, string>>> = names
          const name = (isStandKey(key, named) ? named[key] : undefined) ?? issue.path.join('.')

          return `${name}: ${issue.message}`
        })),
  ]

  return parsed.success && problems.length === 0
    ? { stand: parsed.data as Pick<Stand, K> }
    : { problems }
}
