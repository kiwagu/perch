#!/usr/bin/env bun
/**
 * One run at a time on a checkout's e2e stand. `bun run test:e2e` and `bun run perf:measure` both
 * build into apps/web/dist and restart the checkout's stand with `--reload`, which empties its
 * database and its mailbox, so a second run of either in the same checkout would clear the stand
 * under the first. Each runs its command through this script, before `mcproc exec`: it takes the
 * checkout's stand lock and holds it until the command has ended, its wait for a memory lease
 * included, and a run that finds the lock held is refused at once, with the command and the pid
 * of the run that holds it. The checkouts of one clone each have a stand of their own and a lock
 * of their own, so their runs go at once.
 *
 * The lock is a flock(2) lock on `e2e-stand.lock` in the checkout's own git directory (`.git` of
 * the main checkout, `.git/worktrees/<name>` of a linked one), where no clean of the working tree
 * reaches it. The kernel drops it when its holder exits, however it ends, so a run killed
 * outright leaves nothing to take over. The file holds only the last holder's line, which a
 * refusal quotes. Bun has no flock call, so util-linux's `flock` locks the file this script opened,
 * handed to it as its descriptor 3: the lock belongs to the opened file, which this script keeps
 * open, and Bun opens files close-on-exec, so nothing the command starts holds it.
 * The signals that stop a run (SIGINT, SIGTERM, SIGHUP) are passed to the command, and the lock
 * is held until the command has ended: `kill <pid>` of the holder a refusal names stops its run.
 *
 *   bun tests/e2e/scripts/stand-lock.ts <name> -- <command> [args...]
 *
 * It exits with the command's code (128 and the signal's number when a signal ended it), 75 when
 * the lock is held, 2 on bad arguments.
 */

import { spawn, spawnSync } from 'node:child_process'
import { closeSync, ftruncateSync, openSync, readFileSync, writeSync } from 'node:fs'
import { constants } from 'node:os'
import { join } from 'node:path'

import { root } from './stand'

/** The exit code of a run refused because another run of the checkout holds its stand. */
export const REFUSED = 75

const USAGE = 'Usage: bun tests/e2e/scripts/stand-lock.ts <name> -- <command> [args...]'

const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const

/** The lock held, to be released, or the line of the run that holds it. */
export type StandLock = { readonly release: () => void } | { readonly holder: string }

/** Where the stand lock of the checkout at `checkout` lives: in that checkout's own git directory. */
export function standLockPath(checkout: string): string {
  const gitDir = spawnSync('git', ['rev-parse', '--absolute-git-dir'], {
    cwd: checkout,
    encoding: 'utf8',
  })

  if (gitDir.status !== 0) {
    throw new Error(
      `stand-lock: ${checkout} is not a git checkout, so its stand has no lock: ${gitDir.stderr || gitDir.error?.message}`,
    )
  }

  return join(gitDir.stdout.trim(), 'e2e-stand.lock')
}

/** Takes the lock at `path` for the run `name`, or says which run holds it. */
export function takeStandLock(path: string, name: string): StandLock {
  const file = openSync(path, 'a+')
  const locked = spawnSync('flock', ['--nonblock', '--conflict-exit-code', String(REFUSED), '3'], {
    stdio: ['ignore', 'inherit', 'inherit', file],
  })

  if (locked.status === REFUSED) {
    closeSync(file)

    return {
      holder: readFileSync(path, 'utf8').trim() || 'another run, which has not named itself yet',
    }
  }

  if (locked.status !== 0) {
    closeSync(file)

    throw new Error(
      `stand-lock: flock could not lock ${path} (${locked.error?.message ?? `exit ${locked.status}`}); it comes with util-linux`,
    )
  }

  ftruncateSync(file, 0)
  writeSync(file, `${name} (pid ${process.pid}, since ${new Date().toISOString()})\n`)

  return { release: () => closeSync(file) }
}

/** Runs `command` holding the lock at `path` as `name`; its exit code, or REFUSED. */
export async function runLocked(
  path: string,
  name: string,
  command: readonly string[],
): Promise<number> {
  const lock = takeStandLock(path, name)

  if ('holder' in lock) {
    console.error(
      `stand-lock: ${name} refused: this checkout's e2e stand is in use by ${lock.holder}. ` +
        'Run it again once that run has ended.',
    )

    return REFUSED
  }

  const [program = '', ...args] = command
  const child = spawn(program, args, { stdio: 'inherit' })
  const pass = (signal: NodeJS.Signals) => child.kill(signal)

  for (const signal of SIGNALS) {
    process.on(signal, pass)
  }

  try {
    return await new Promise<number>((resolve) => {
      child.once('error', (error) => {
        console.error(`stand-lock: ${program} could not start: ${error.message}`)
        resolve(1)
      })
      child.once('exit', (code, signal) =>
        resolve(code ?? 128 + (signal === null ? 0 : constants.signals[signal])),
      )
    })
  } finally {
    for (const signal of SIGNALS) {
      process.off(signal, pass)
    }

    lock.release()
  }
}

if (import.meta.main) {
  const [name, separator, ...command] = process.argv.slice(2)

  if (name === undefined || separator !== '--' || command.length === 0) {
    console.error(USAGE)
    process.exit(2)
  }

  process.exit(await runLocked(standLockPath(root), name, command))
}
