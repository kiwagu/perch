#!/usr/bin/env bun
/**
 * One run at a time on a checkout's e2e stand. `bun run test:e2e` and `bun run perf:measure` both
 * build into apps/web/dist and restart the checkout's stand with `--reload`, which empties its
 * database and its mailbox, so a second run of either in the same checkout would clear the stand
 * under the first. Each runs its command through this script, before `mcproc exec`: it takes the
 * checkout's stand lock and holds it until the whole run has ended, its wait for a memory lease
 * included, and a run that finds the lock held is refused at once, with the command and the pid
 * of the run that holds it. The checkouts of one clone each have a stand of their own and a lock
 * of their own, so their runs go at once.
 *
 * The lock is a flock(2) lock on `e2e-stand.lock` in the checkout's own git directory (`.git` of
 * the main checkout, `.git/worktrees/<name>` of a linked one), where no clean of the working tree
 * reaches it, and which the kernel drops when its holder exits, however it ends. Bun has no flock
 * call, so util-linux's `flock` locks the file this script opened, handed to it as its descriptor
 * 3: the lock belongs to the opened file, which this script keeps open, and Bun opens files
 * close-on-exec, so nothing the command starts holds it.
 *
 * A run outlives its command when a process in between ends first: the gate recorder dies at a
 * SIGTERM while the launcher and Playwright below it go on. So this script follows the run, every
 * process below the command that stays in this script's session, read from /proc twice a second
 * (`run-processes.ts`: a daemon a run may start, such as pm2's, leaves the session and is not
 * followed, nor are Playwright's browsers, which end with their driver). A signal that stops a
 * run (SIGINT, SIGTERM, SIGHUP) goes to every process of it, so `kill <pid>` of the holder a
 * refusal names stops the whole run, and the lock is held until the last of them has ended. The
 * lock file holds the holder's line and the run's processes: a refusal quotes the line, and when
 * a holder is killed outright (SIGKILL) while its run goes on, the next run is refused until
 * those processes have ended. A run that ends cleanly empties it.
 *
 *   bun tests/e2e/scripts/stand-lock.ts <name> -- <command> [args...]
 *
 * It exits with the command's code (128 and the signal's number when a signal ended it), 75 when
 * the stand is in use, 2 on bad arguments.
 */

import { spawn, spawnSync } from 'node:child_process'
import {
  closeSync,
  constants as files,
  ftruncateSync,
  openSync,
  readFileSync,
  writeSync,
} from 'node:fs'
import { constants } from 'node:os'
import { join } from 'node:path'

import { followRun, processTable, type Run, stillRunning } from './run-processes'
import { root } from './stand'

/** The exit code of a run refused because another run of the checkout holds its stand. */
export const REFUSED = 75

const USAGE = 'Usage: bun tests/e2e/scripts/stand-lock.ts <name> -- <command> [args...]'

const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const

/** How often the run's processes are read again, in milliseconds. */
const FOLLOW_EVERY = 500

/** How long the run may outlive its command before this script says what it waits for. */
const QUIET_FOR = 2000

/** The lock held, with the run it covers kept in its file, or the line of the run that holds it. */
export type StandLock =
  | { readonly record: (run: Run) => void; readonly release: () => void }
  | { readonly holder: string }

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

/** Takes the lock at `path` for the run `name`, or says which run holds the stand. */
export function takeStandLock(path: string, name: string): StandLock {
  const file = openSync(path, files.O_RDWR | files.O_CREAT, 0o644)
  const locked = spawnSync('flock', ['--nonblock', '--conflict-exit-code', String(REFUSED), '3'], {
    stdio: ['ignore', 'inherit', 'inherit', file],
  })

  if (locked.status !== 0 && locked.status !== REFUSED) {
    closeSync(file)

    throw new Error(
      `stand-lock: flock could not lock ${path} (${locked.error?.message ?? `exit ${locked.status}`}); it comes with util-linux`,
    )
  }

  const [line = '', self = '', ...runLines] = readFileSync(path, 'utf8').split('\n')
  const table = processTable()

  if (locked.status === REFUSED) {
    closeSync(file)

    // Between its flock and its first line a new holder still shows the last one's line.
    return { holder: stillRunning([self], table).length > 0 ? line : 'a run that is just starting' }
  }

  const left = stillRunning(runLines, table)

  if (left.length > 0) {
    closeSync(file)

    return {
      holder: `${line}, whose run goes on without it: ${left.map((found) => `pid ${found.pid} (${found.name})`).join(', ')}`,
    }
  }

  const holder = `${name} (pid ${process.pid}, since ${new Date().toISOString()})`
  const own = `${process.pid} ${table.get(process.pid)?.start ?? 0}`
  let written = ''
  const record = (run: Run) => {
    const text = `${[holder, own, ...[...run].map(([pid, start]) => `${pid} ${start}`)].join('\n')}\n`

    if (text !== written) {
      writeSync(file, text, 0)
      ftruncateSync(file, Buffer.byteLength(text))
      written = text
    }
  }

  record(new Map())

  return {
    record,
    release: () => {
      ftruncateSync(file, 0)
      closeSync(file)
    },
  }
}

/** Runs `command` holding the lock at `path` as `name` until its whole run has ended; its exit code, or REFUSED. */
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

  const session = processTable().get(process.pid)?.session ?? 0
  const [program = '', ...args] = command
  const child = spawn(program, args, { stdio: 'inherit' })
  let run: Run = new Map()
  const look = () => {
    run = followRun(run, child.pid, processTable(), session)
    lock.record(run)
  }
  const pass = (signal: NodeJS.Signals) => {
    look()

    for (const pid of run.keys()) {
      try {
        process.kill(pid, signal)
      } catch {
        // it ended meanwhile
      }
    }
  }

  look()

  const following = setInterval(look, FOLLOW_EVERY)

  for (const signal of SIGNALS) {
    process.on(signal, pass)
  }

  try {
    const code = await new Promise<number>((resolve) => {
      child.once('error', (error) => {
        console.error(`stand-lock: ${program} could not start: ${error.message}`)
        resolve(1)
      })
      child.once('exit', (exit, signal) =>
        resolve(exit ?? 128 + (signal === null ? 0 : constants.signals[signal])),
      )
    })
    const ended = Date.now()
    let told = false

    for (look(); run.size > 0; look()) {
      if (!told && Date.now() - ended > QUIET_FOR) {
        console.error(
          `stand-lock: ${name}'s command has ended; the stand stays locked until the rest of its run has: pid ${[...run.keys()].join(', ')}`,
        )
        told = true
      }

      await Bun.sleep(100)
    }

    return code
  } finally {
    clearInterval(following)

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
