#!/usr/bin/env bun
/**
 * Starts a local stand's worker, as the mcproc manifest's worker apps run it: the port of the
 * stand's SurrealDB comes in as a flag (from the manifest's vars, resolved for this checkout's
 * slot), the stand operator defines the stand's database users on it, the worker's among them, and
 * this process then becomes the command after `--`, run with the worker's settings for that stand
 * (`workerSettings`). The worker does not wait for the gateway: on an empty database it waits for
 * the gateway's schema itself. Run it from the repository root.
 *
 *   bun scripts/stand-worker/cli.ts --surreal=8000 -- bun apps/worker/src/index.ts
 */

import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

import {
  becomeCommand,
  defineStandUsers,
  STAND_FLAGS,
  standSchema,
  workerSettings,
} from '../stand-gateway/index.ts'

const root = fileURLToPath(new URL('../..', import.meta.url))
const argv = process.argv.slice(2)
const end = argv.indexOf('--')
const command = end === -1 ? [] : argv.slice(end + 1)

function fail(message: string): never {
  console.error(`stand-worker: ${message}`)
  process.exit(1)
}

if (command.length === 0) {
  fail('give the command that runs the worker after --')
}

const flags = (() => {
  try {
    return parseArgs({
      args: argv.slice(0, end),
      options: { [STAND_FLAGS.surreal]: { type: 'string' } },
      strict: true,
      allowPositionals: false,
    }).values
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error))
  }
})()
const read = standSchema.pick({ surreal: true }).safeParse({ surreal: flags[STAND_FLAGS.surreal] })

if (!read.success) {
  fail(`--${STAND_FLAGS.surreal}: ${read.error.issues.map((issue) => issue.message).join('; ')}`)
}

if (defineStandUsers(read.data, root) !== 0) {
  process.exit(1)
}

fail(becomeCommand(command, { ...process.env, ...workerSettings(read.data) }))
