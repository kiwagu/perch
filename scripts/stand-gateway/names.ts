/**
 * The names a stand's values (`settings.ts`) go by: the vars of the mcproc manifest that hold
 * each stand's, and the flags the manifest's gateway and worker apps pass them in. `bun run dev`
 * reads the dev stand's vars from `mcproc --json describe`; `names.spec.ts` holds the manifest's
 * gateway apps to the same vars.
 */

import type { GatewayStand, StandNames, WorkerStand } from './settings.ts'

/** The manifest vars of each stand's values; the From and the auth secret are the stands' own. */
export const STAND_VARS = {
  dev: {
    surreal: 'surreal_dev',
    gateway: 'gateway',
    front: 'front',
    smtp: 'maildev_smtp',
    mailFrom: 'stand_mail_from',
    authSecret: 'stand_auth_secret',
  },
  e2e: {
    surreal: 'surreal_e2e',
    gateway: 'gateway_e2e',
    front: 'front_e2e',
    smtp: 'maildev_smtp_e2e',
    mailFrom: 'stand_mail_from',
    authSecret: 'stand_auth_secret',
  },
} as const satisfies Readonly<Record<string, StandNames>>

export type StandName = keyof typeof STAND_VARS

/**
 * The flag that carries each of a stand's values to its launchers, without its leading `--`: the
 * gateway's (`cli.ts`) take its own values, the worker's (`scripts/stand-worker/cli.ts`) its own.
 */
export const GATEWAY_FLAGS = {
  surreal: 'surreal',
  gateway: 'gateway',
  front: 'front',
  authSecret: 'auth-secret',
} as const satisfies Readonly<Record<keyof GatewayStand, string>>

export const WORKER_FLAGS = {
  surreal: 'surreal',
  smtp: 'smtp',
  mailFrom: 'mail-from',
} as const satisfies Readonly<Record<keyof WorkerStand, string>>

export const STAND_FLAGS = { ...GATEWAY_FLAGS, ...WORKER_FLAGS } as const satisfies StandNames
