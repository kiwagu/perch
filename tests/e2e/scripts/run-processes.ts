/**
 * The processes of a run on the e2e stand, read from /proc (Linux): `stand-lock.ts` follows a
 * run with them, so that it holds the checkout's stand until the last process of the run has
 * ended, not only its command. A run is the command and every process below it that stays in the
 * session of the one who follows it: a daemon a run may start (pm2's) leaves the session, and so do
 * Playwright's browsers, which end with their driver. A process is told from a later one that
 * reuses its pid by its start time, so a run keeps following a process whose parent has ended.
 */

import { readdirSync, readFileSync } from 'node:fs'

/** A process as /proc/<pid>/stat gives it. */
export type Process = {
  readonly pid: number
  readonly name: string
  readonly parent: number
  readonly session: number
  /** When it started, in clock ticks since boot: a later process with its pid starts later. */
  readonly start: number
}

/** The processes of a run, each pid with its start. */
export type Run = ReadonlyMap<number, number>

/** Every process of the host now, by pid. */
export function processTable(): Map<number, Process> {
  const table = new Map<number, Process>()

  for (const entry of readdirSync('/proc')) {
    if (!/^\d+$/.test(entry)) {
      continue
    }

    let stat: string

    try {
      stat = readFileSync(`/proc/${entry}/stat`, 'utf8')
    } catch {
      continue // it ended meanwhile
    }

    // The name stands in parentheses and may hold any character: the fields follow its last one.
    const close = stat.lastIndexOf(')')
    const fields = stat.slice(close + 2).split(' ')

    table.set(Number(entry), {
      pid: Number(entry),
      name: stat.slice(stat.indexOf('(') + 1, close),
      parent: Number(fields[1]),
      session: Number(fields[3]),
      start: Number(fields[19]),
    })
  }

  return table
}

/** The processes listed as `<pid> <start>` lines that still run. */
export function stillRunning(
  lines: readonly string[],
  table: ReadonlyMap<number, Process>,
): Process[] {
  return lines.flatMap((line) => {
    const listed = /^(\d+) (\d+)$/.exec(line)
    const found = listed === null ? undefined : table.get(Number(listed[1]))

    return found !== undefined && found.start === Number(listed?.[2]) ? [found] : []
  })
}

/**
 * The run of `command`, a child of this process, now: the processes of `run` that still run in
 * `session`, the command itself while it runs, and every process below them that stays in
 * `session`.
 */
export function followRun(
  run: Run,
  command: number | undefined,
  table: ReadonlyMap<number, Process>,
  session: number,
): Map<number, number> {
  const next = new Map<number, number>()
  const top = command === undefined ? undefined : table.get(command)

  if (top !== undefined && top.parent === process.pid && top.session === session) {
    next.set(top.pid, top.start)
  }

  for (const [pid, start] of run) {
    const found = table.get(pid)

    if (found !== undefined && found.start === start && found.session === session) {
      next.set(pid, start)
    }
  }

  let grown = true

  while (grown) {
    grown = false

    for (const found of table.values()) {
      if (!next.has(found.pid) && next.has(found.parent) && found.session === session) {
        next.set(found.pid, found.start)
        grown = true
      }
    }
  }

  return next
}
