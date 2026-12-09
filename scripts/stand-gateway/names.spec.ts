import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'

import { z } from '@workspace/zod'

import { STAND_FLAGS, STAND_VARS, type StandName } from './names.ts'
import type { Stand } from './settings.ts'

const manifest = z
  .object({
    apps: z.record(
      z.string(),
      z.object({
        run: z.string(),
        pm2: z.object({ kill_timeout: z.number().optional() }).optional(),
        depends_on: z
          .array(z.union([z.string(), z.object({ app: z.string() })]))
          .optional()
          .default([]),
      }),
    ),
    profiles: z.record(z.string(), z.array(z.string())),
  })
  .parse(
    Bun.YAML.parse(readFileSync(new URL('../../.mcproc/mcproc.yaml', import.meta.url), 'utf8')),
  )

/** The manifest's gateway app of each stand. */
const GATEWAY_APPS = [
  ['dev', 'gateway'],
  ['e2e', 'gateway-e2e'],
] as const satisfies readonly (readonly [StandName, string])[]

/** The values each process is started from: the gateway's, and the worker's. */
const GATEWAY_KEYS = [
  'surreal',
  'gateway',
  'front',
  'authSecret',
] as const satisfies readonly (keyof Stand)[]
const WORKER_KEYS = ['surreal', 'smtp', 'mailFrom'] as const satisfies readonly (keyof Stand)[]

/** The flag passing `key` of `stand`'s values, as the manifest writes it. */
const flagOf = (stand: StandName, key: keyof Stand): string => {
  const name = STAND_VARS[stand][key]
  // The From carries spaces, so the shell gets it quoted.
  const value = key === 'mailFrom' ? `'{{ ${name} }}'` : `{{ ${name} }}`

  return `--${STAND_FLAGS[key]}=${value} `
}

const runOf = (app: string): string => manifest.apps[app]?.run ?? ''

const dependenciesOf = (app: string): string[] =>
  (manifest.apps[app]?.depends_on ?? []).map((dependency) =>
    typeof dependency === 'string' ? dependency : dependency.app,
  )

/** An app and everything a start of it brings up first. */
const withDependencies = (app: string, seen = new Set<string>()): Set<string> => {
  if (!seen.has(app)) {
    seen.add(app)
    for (const dependency of dependenciesOf(app)) {
      withDependencies(dependency, seen)
    }
  }

  return seen
}

describe("the manifest's gateway apps", () => {
  it.each(GATEWAY_APPS)(
    "start the %s stand's gateway through the shared settings",
    (_stand, app) => {
      expect(runOf(app)).toStartWith('exec bun scripts/stand-gateway/cli.ts ')
      expect(runOf(app)).toEndWith(' -- bun apps/gateway/src/index.ts')
    },
  )

  it.each(GATEWAY_APPS)(
    "pass the %s stand's values from the vars bun run dev reads for it",
    (stand, app) => {
      for (const key of GATEWAY_KEYS) {
        expect(runOf(app)).toContain(flagOf(stand, key))
      }

      // The gateway knows no mail server: the worker sends the mails.
      expect(runOf(app)).not.toContain(`--${STAND_FLAGS.smtp}=`)
      expect(runOf(app)).not.toContain(`--${STAND_FLAGS.mailFrom}=`)
    },
  )
})

/** The manifest's worker app of each stand. */
const WORKER_APPS = [
  ['dev', 'worker'],
  ['e2e', 'worker-e2e'],
] as const satisfies readonly (readonly [StandName, string])[]

describe("the manifest's worker apps", () => {
  it.each(WORKER_APPS)(
    "start the %s stand's worker through its launcher, on that stand's SurrealDB and MailDev",
    (stand, app) => {
      expect(runOf(app)).toStartWith('exec bun scripts/stand-worker/cli.ts ')
      expect(runOf(app)).toEndWith(' -- bun apps/worker/src/index.ts')

      for (const key of WORKER_KEYS) {
        expect(runOf(app)).toContain(flagOf(stand, key))
      }
    },
  )

  it.each(WORKER_APPS)("join the %s stand's profile", (stand, app) => {
    expect(manifest.profiles[stand]).toContain(app)
  })

  it.each(WORKER_APPS)(
    "give the %s stand's worker more than its ten-second stop before pm2 kills it",
    (_stand, app) => {
      expect(manifest.apps[app]?.pm2?.kill_timeout).toBeGreaterThanOrEqual(15_000)
    },
  )
})

describe('the services profile', () => {
  it("starts the dev stand's dedicated services", () => {
    expect(manifest.profiles['services']).toEqual(['surrealdb-dev', 'maildev-dev', 'caddy-dev'])
  })

  it('brings up none of the Bun dev scripts bun run dev runs, dependencies included', () => {
    const started = new Set(
      (manifest.profiles['services'] ?? []).flatMap((app) => [...withDependencies(app)]),
    )

    expect([...started].sort()).toEqual(['caddy-dev', 'maildev-dev', 'surrealdb-dev'])
  })
})
