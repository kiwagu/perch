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
 * SIGTERM while the launcher and Playwright below it go on. So the command runs as a process
 * group of its own (`process-group.ts`), which every process it starts stays in, whoever its
 * parent is by then, unless it leaves on purpose as a daemon does. A signal that stops a run
 * (SIGINT, SIGTERM, SIGHUP) goes to the whole group, and again to each process that joins the
 * group afterwards, so `kill <pid>` of the holder a refusal names stops the whole run; the lock is
 * held until no process is left in the group. The lock file holds the holder's line and the run's
 * group with the start of its first process: a refusal quotes the line, and when a holder is
 * killed outright (SIGKILL) while its run goes on, the next run is refused until that group is
 * empty, unless the group's number was taken since by another process. The command starts only
 * once its group is in the file (`GATE`). A run that ends cleanly empties the file.
 *
 *   bun tests/e2e/scripts/stand-lock.ts <name> -- <command> [args...]
 *
 * It exits with the command's code (128 and the signal's number when a signal ended it, 127 when
 * the command is not found), 75 when the stand is in use, 2 on bad arguments.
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
import { Writable } from 'node:stream'

import { groupMembers, groupRuns, startOf } from './process-group'
import { root } from './stand'

/** The exit code of a run refused because another run of the checkout holds its stand. */
export const REFUSED = 75

const USAGE = 'Usage: bun tests/e2e/scripts/stand-lock.ts <name> -- <command> [args...]'

const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const

/** How often a stopping run's group is read for processes that joined it, in milliseconds. */
const STOPPING_EVERY = 100

/** How long the run may outlive its command before this script says what it waits for. */
const QUIET_FOR = 2000

/**
 * The command waits in its process group at this gate until the holder, the group recorded,
 * writes `go` to its descriptor 3; a holder killed outright before that ends the gate with the
 * command unstarted, so no moment exists where the command runs and its group is unrecorded.
 */
const GATE = 'IFS= read -r go <&3; exec 3<&-; [ "$go" = go ] && exec "$@"'

/** The lock held: it keeps its run's group in its file, and lets the stand go. */
export type HeldLock = {
  readonly group: (id: number, start: number) => void
  readonly release: () => void
}

/** The lock held, or the line of the run that holds it. */
export type StandLock = HeldLock | { readonly holder: string }

/** The processes of the group `group` for a message, as `pid N (name)`. */
function named(group: number): string {
  const members = groupMembers(group).map((found) => `pid ${found.pid} (${found.name})`)

  return members.length > 0 ? members.join(', ') : 'its processes'
}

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

  // The holder's line, its own `<pid> <start>`, and `group <id> <start>` once its command runs.
  const [line = '', self = '', groupLine = ''] = readFileSync(path, 'utf8').split('\n')

  if (locked.status === REFUSED) {
    closeSync(file)

    const [pid, start] = self.split(' ').map(Number)
    const named = pid !== undefined && start !== undefined && startOf(pid) === start

    // Until the holder writes its line, the file shows an ended run's, or none.
    return { holder: named ? line : 'another run, which has not named itself yet' }
  }

  const [, id = '', first = ''] = /^group (\d+) (\d+)$/.exec(groupLine) ?? []
  const earlier = Number(id)
  // One look at the process with the group's number: running with another start, it took the
  // number anew (Linux gives no process the number of a group that still has a process); gone or
  // the same, the group is the run's, and the kernel says whether it still has a process.
  const now = id === '' ? undefined : startOf(earlier)
  const reused = now !== undefined && now !== Number(first)

  if (id !== '' && !reused && groupRuns(earlier)) {
    closeSync(file)

    return {
      holder: `${line}, whose run goes on without it in process group ${id}: ${named(earlier)}`,
    }
  }

  const holder = `${name} (pid ${process.pid}, since ${new Date().toISOString()})\n${process.pid} ${startOf(process.pid)}\n`
  const write = (text: string) => {
    writeSync(file, text, 0)
    ftruncateSync(file, Buffer.byteLength(text))
  }

  write(holder)

  return {
    group: (id, start) => write(`${holder}group ${id} ${start}\n`),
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

  return runHolding(lock, name, command)
}

/** Runs `command` as `name` under the held `lock`, until its whole run has ended; its exit code. */
export async function runHolding(
  lock: HeldLock,
  name: string,
  command: readonly string[],
): Promise<number> {
  let group: number | undefined
  let stopping: NodeJS.Signals | undefined
  let watching: ReturnType<typeof setInterval> | undefined
  // The processes of the group a stop signal has reached, as `<pid> <start>`.
  const reached = new Set<string>()
  const reachLate = () => {
    for (const late of group === undefined ? [] : groupMembers(group)) {
      const key = `${late.pid} ${late.start}`

      if (stopping !== undefined && !reached.has(key) && startOf(late.pid) === late.start) {
        reached.add(key)

        try {
          process.kill(late.pid, stopping)
        } catch {
          // it ended meanwhile
        }
      }
    }
  }
  const pass = (signal: NodeJS.Signals) => {
    stopping = signal

    if (group !== undefined) {
      // Read before the signal: a process that joins in between gets the group's signal too.
      for (const member of groupMembers(group)) {
        reached.add(`${member.pid} ${member.start}`)
      }

      try {
        process.kill(-group, signal)
      } catch {
        // the group has ended
      }

      watching ??= setInterval(reachLate, STOPPING_EVERY)
    }
  }

  // Before the command starts, so no signal finds the script without them.
  for (const signal of SIGNALS) {
    process.on(signal, pass)
  }

  try {
    const [program = '', ...args] = command
    const child = spawn('sh', ['-c', GATE, 'stand-lock', program, ...args], {
      stdio: ['inherit', 'inherit', 'inherit', 'pipe'],
      detached: true,
    })
    const gate = child.stdio[3]

    gate?.on('error', () => {}) // a stop signal may end the gate first: its exit says so
    group = child.pid

    if (group !== undefined) {
      lock.group(group, startOf(group) ?? 0)
    }

    if (gate instanceof Writable) {
      gate.end('go\n')
    }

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

    while (group !== undefined && groupRuns(group)) {
      if (!told && Date.now() - ended > QUIET_FOR) {
        console.error(
          `stand-lock: ${name}'s command has ended; the stand stays locked until the rest of its run (process group ${group}) has: ${named(group)}`,
        )
        told = true
      }

      await Bun.sleep(STOPPING_EVERY)
    }

    return code
  } finally {
    clearInterval(watching)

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
