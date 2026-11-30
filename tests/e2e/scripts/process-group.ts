/**
 * The processes of a process group, read from /proc (Linux). `stand-lock.ts` runs a command as a
 * process group of its own and holds the checkout's stand until the group has no process left.
 * Every process the command starts stays in its group, also once its parent has ended, unless
 * it leaves on purpose for a group or a session of its own, as a daemon does (pm2's) and as
 * Playwright's browsers do, which end with their driver. A process that has ended and waits
 * for its parent to collect it (a zombie) runs nothing and is not counted.
 */

import { readdirSync, readFileSync } from 'node:fs'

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
