import { afterAll, afterEach, describe, expect, it } from 'bun:test'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { groupMembers, startOf } from './process-group'

const scratch = mkdtempSync(join(tmpdir(), 'process-group-'))
const groups: number[] = []

afterEach(() => {
  for (const group of groups.splice(0)) {
    try {
      process.kill(-group, 'SIGKILL')
    } catch {
      // already ended
    }
  }
})

afterAll(() => rmSync(scratch, { recursive: true, force: true }))

/** Waits until `check` holds, ten seconds at most. */
async function until(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 10_000

  while (!check()) {
    if (Date.now() > deadline) {
      throw new Error('process-group.spec: waited ten seconds in vain')
    }

    await Bun.sleep(20)
  }
}

/** A shell command in a process group of its own; its group's id. */
function group(command: string): number {
  const child = spawn('sh', ['-c', command], { stdio: 'ignore', detached: true })

  groups.push(child.pid ?? 0)

  return child.pid ?? 0
}

describe('the processes of a process group', () => {
  it('are every process that still runs in it, its first one gone or not', async () => {
    const file = join(scratch, 'second')
    const id = group(`sleep 30 & echo $! > ${file}; exec sleep 30`)

    await until(() => existsSync(file) && readFileSync(file, 'utf8').trim() !== '')

    const second = Number(readFileSync(file, 'utf8'))

    expect(
      groupMembers(id)
        .map(({ pid, name }) => `${pid} ${name}`)
        .sort(),
    ).toEqual([`${id} sleep`, `${second} sleep`].sort())

    process.kill(id, 'SIGKILL')
    await until(() => groupMembers(id).length === 1)

    expect(groupMembers(id).map(({ pid }) => pid)).toEqual([second])
  })

  it('leave out one that has ended and waits for its parent to collect it', async () => {
    const file = join(scratch, 'zombie')

    // A process that ends in a group of its own, its parent outside that group never collecting it.
    group(`(setsid sh -c 'echo $$ > ${file}') & exec sleep 30`)
    await until(() => existsSync(file) && readFileSync(file, 'utf8').trim() !== '')

    const zombie = Number(readFileSync(file, 'utf8'))

    await until(() => readFileSync(`/proc/${zombie}/stat`, 'utf8').includes(') Z '))

    expect(groupMembers(zombie)).toEqual([])
  })

  it('carry their start, which tells a process from a later one with its pid', () => {
    const own = startOf(process.pid)

    expect(own).toBeGreaterThan(0)
    expect(startOf(process.pid)).toBe(own)
    expect(startOf(2 ** 31 - 1)).toBeUndefined()
  })
})
