/**
 * The processes of a process group, read from /proc (Linux). `stand-lock.ts` runs a command as a
 * process group of its own and holds the checkout's stand until the group has no process left.
 * Every process the command starts stays in its group, also once its parent has ended, unless
 * it leaves on purpose for a group or a session of its own, as a daemon does (pm2's) and as
 * Playwright's browsers do, which end with their driver. Whether a group still has a process is
 * the kernel's answer (`groupRuns`), which no fork or exit in between can mislead; a reading of
 * /proc can, so it only names the processes and finds the ones that joined late. A process that
 * has ended and waits for its parent to collect it (a zombie) runs nothing and is not named.
 * The group is started behind a gate (`startGated`), so its holder records it before its command
 * runs.
 */

import { type ChildProcess, spawn } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { Writable } from 'node:stream'

/**
 * The shell in front of the command: already in its own process group, it waits for the line `go`
 * on its descriptor 3, then closes the descriptor and becomes the command. Anything else, the
 * pipe's end when its holder is killed outright included, ends it with the command unstarted.
 */
const GATE = 'IFS= read -r go <&3; exec 3<&-; [ "$go" = go ] && exec "$@"'

/** A command started as a process group of its own, held at its gate until `open` says if it goes. */
export type Gated = { readonly child: ChildProcess; readonly open: (go: boolean) => void }

/** Starts `command` as a process group of its own, waiting at its gate. */
export function startGated(command: readonly string[]): Gated {
  const child = spawn('sh', ['-c', GATE, 'stand-lock', ...command], {
    stdio: ['inherit', 'inherit', 'inherit', 'pipe'],
    detached: true,
  })
  const gate = child.stdio[3]

  gate?.on('error', () => {}) // a stop signal may end the gate first: its exit says so

  return {
    child,
    open: (go) => {
      if (gate instanceof Writable) {
        gate.end(go ? 'go\n' : '')
      }
    },
  }
}

/** A process of a group, with its start telling it from a later process with its pid. */
export type Member = { readonly pid: number; readonly name: string; readonly start: number }

/** A process as /proc/<pid>/stat gives it: what a group needs of it. */
type Stat = Member & { readonly state: string; readonly group: number }

/** The process `pid` from /proc, when it still exists. */
function stat(pid: number): Stat | undefined {
  let text: string

  try {
    text = readFileSync(`/proc/${pid}/stat`, 'utf8')
  } catch {
    return undefined // it has ended
  }

  // The name stands in parentheses and may hold any character: the fields follow its last one.
  const close = text.lastIndexOf(')')
  const fields = text.slice(close + 2).split(' ')

  return {
    pid,
    name: text.slice(text.indexOf('(') + 1, close),
    state: fields[0] ?? '',
    group: Number(fields[2]),
    start: Number(fields[19]),
  }
}

/** When the process `pid` started (in clock ticks since boot), while it runs. */
export function startOf(pid: number): number | undefined {
  const found = stat(pid)

  return found === undefined || found.state === 'Z' ? undefined : found.start
}

/** The processes of the group `group` that still run. */
export function groupMembers(group: number): Member[] {
  return readdirSync('/proc').flatMap((entry) => {
    const found = /^\d+$/.test(entry) ? stat(Number(entry)) : undefined

    return found !== undefined && found.group === group && found.state !== 'Z'
      ? [{ pid: found.pid, name: found.name, start: found.start }]
      : []
  })
}

/**
 * Whether any process is in the group `group`, by the kernel's own answer: a signal 0 to the
 * group fails with ESRCH only when no process is in it, and a parent that forks and ends in
 * between cannot slip past it. A process that has ended still counts until it is collected,
 * which for a process of a run comes at once: its parent is another process of the run, the
 * holder (for the first one) or init (for an orphan), and each of them collects it.
 */
export function groupRuns(group: number): boolean {
  try {
    process.kill(-group, 0)

    return true
  } catch (error) {
    // EPERM says a process is there, of another user; only ESRCH says none is.
    return !(error instanceof Error && 'code' in error && error.code === 'ESRCH')
  }
}
