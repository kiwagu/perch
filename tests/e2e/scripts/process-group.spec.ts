import { afterAll, afterEach, describe, expect, it } from 'bun:test'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { groupMembers, groupRuns, startOf } from './process-group'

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

  if (child.pid === undefined) {
    throw new Error('process-group.spec: sh did not start')
  }

  groups.push(child.pid)

  return child.pid
}

describe('the processes of a process group', () => {
  it('are every process that still runs in it, its first one gone or not', async () => {
    const file = join(scratch, 'second')
    const id = group(`sleep 30 & echo $! > ${file}; exec sleep 30`)

    await until(() => existsSync(file) && readFileSync(file, 'utf8').trim() !== '')

    const second = Number(readFileSync(file, 'utf8'))
    const named = () =>
      groupMembers(id)
        .map(({ pid, name }) => `${pid} ${name}`)
        .sort()
    const expected = [`${id} sleep`, `${second} sleep`].sort()

    // Each shell turns into its `sleep` a moment after the pid file shows.
    await until(() => named().join() === expected.join())

    expect(named()).toEqual(expected)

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

  it('run, by the kernel, while any process is in the group, however fast its processes hand on', async () => {
    const [stop, relay] = [join(scratch, 'stop'), join(scratch, 'relay')]

    writeFileSync(relay, `[ -e ${stop} ] && exit 0\nsh ${relay} &\n`)

    const id = group(`exec sh ${relay}`)

    for (let look = 0; look < 200; look += 1) {
      expect(groupRuns(id)).toBe(true)
      await Bun.sleep(5)
    }

    writeFileSync(stop, '')
    await until(() => !groupRuns(id))
  })

  it('carry their start, which tells a process from a later one with its pid', () => {
    const own = startOf(process.pid)

    expect(own).toBeGreaterThan(0)
    expect(startOf(process.pid)).toBe(own)
    expect(startOf(2 ** 31 - 1)).toBeUndefined()
  })
})
