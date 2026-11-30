import { afterAll, afterEach, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test'
import { type ChildProcess, spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { runLocked, type StandLock, standLockPath, takeStandLock } from './stand-lock'

// The runs below start processes of their own, and a loaded host slows them down.
setDefaultTimeout(20_000)

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'stand-lock-')))
const script = join(import.meta.dir, 'stand-lock.ts')

// Inside a git hook the inherited GIT_* variables point at the real repository, and `git -C`
// would read that one instead of the temporary checkouts: the spec runs without them.
const inherited = Object.entries(process.env).filter(([name]) => name.startsWith('GIT_'))

beforeAll(() => {
  for (const [name] of inherited) {
    Reflect.deleteProperty(process.env, name)
  }
})

const children: ChildProcess[] = []
const pids: number[] = []
const locks: StandLock[] = []

afterEach(() => {
  for (const lock of locks.splice(0)) {
    if ('release' in lock) {
      lock.release()
    }
  }

  // A holder passes SIGTERM on to its run, so neither outlives the test.
  for (const child of children.splice(0)) {
    child.kill('SIGTERM')
  }

  for (const pid of pids.splice(0)) {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      // already ended
    }
  }
})

afterAll(() => {
  for (const [name, value] of inherited) {
    process.env[name] = value
  }

  rmSync(scratch, { recursive: true, force: true })
})

let counter = 0

/** A fresh file name of its own for one test. */
function fresh(what: string): string {
  counter += 1

  return join(scratch, `${what}-${counter}`)
}

function take(path: string, name: string): StandLock {
  const lock = takeStandLock(path, name)

  locks.push(lock)

  return lock
}

/** The line of the run that holds the stand, when `lock` was refused. */
function holderOf(lock: StandLock): string | undefined {
  return 'holder' in lock ? lock.holder : undefined
}

/** Waits until `check` holds, ten seconds at most: the host may be loaded. */
async function until(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 10_000

  while (!check()) {
    if (Date.now() > deadline) {
      throw new Error('stand-lock.spec: waited ten seconds in vain')
    }

    await Bun.sleep(20)
  }
}

/** Another process that runs `command` under the lock at `path` as `name`. */
function holder(path: string, name: string, command: readonly string[]): ChildProcess {
  const source = `import { runLocked } from ${JSON.stringify(script)}
process.exit(await runLocked(${JSON.stringify(path)}, ${JSON.stringify(name)}, ${JSON.stringify(command)}))`
  const child = spawn('bun', ['-e', source], { stdio: ['ignore', 'ignore', 'pipe'] })

  children.push(child)

  return child
}

/** The pid a test's command wrote into `file`, to be killed after the test. */
async function pidIn(file: string): Promise<number> {
  await until(() => existsSync(file) && readFileSync(file, 'utf8').trim() !== '')

  const pid = Number(readFileSync(file, 'utf8'))

  pids.push(pid)

  return pid
}

/** Whether the lock file at `path` lists `pid` among its run's processes. */
function lists(path: string, pid: number): boolean {
  return readFileSync(path, 'utf8')
    .split('\n')
    .slice(2)
    .some((line) => line.startsWith(`${pid} `))
}

function exited(child: ChildProcess): Promise<number | null> {
  return new Promise((resolve) => child.once('exit', (code) => resolve(code)))
}

/** A shell loop that waits for `file` to appear. */
const waitFor = (file: string) => `until [ -e ${file} ]; do sleep 0.05; done`

function git(cwd: string, ...args: string[]): void {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' })

  expect(result.stderr).toBe('')
  expect(result.status).toBe(0)
}

describe("the e2e stand's lock of a checkout", () => {
  it("lies in each checkout's own git directory, so two checkouts hold theirs at once", () => {
    const main = join(scratch, 'main')

    git(scratch, 'init', '--quiet', main)
    git(main, 'worktree', 'add', '--quiet', '--orphan', '-b', 'other', join(scratch, 'other'))

    const mainLock = standLockPath(main)
    const otherLock = standLockPath(join(scratch, 'other'))

    expect(mainLock).toBe(join(main, '.git', 'e2e-stand.lock'))
    expect(otherLock).toBe(join(main, '.git', 'worktrees', 'other', 'e2e-stand.lock'))
    expect('release' in take(mainLock, 'test:e2e')).toBe(true)
    expect('release' in take(otherLock, 'test:e2e')).toBe(true)
  })

  it('refuses a second run while another process holds it, naming its command and pid', async () => {
    const path = fresh('lock')
    const first = holder(path, 'test:e2e', ['sleep', '30'])

    await until(() => existsSync(path) && readFileSync(path, 'utf8').includes('test:e2e'))

    const second = take(path, 'perf:measure')

    expect(holderOf(second)).toMatch(
      new RegExp(`^test:e2e \\(pid ${first.pid}, since \\d{4}-\\d\\d-\\d\\dT[\\d:.]+Z\\)$`),
    )
  })

  it('names no ended holder while a new one is still starting', async () => {
    const path = fresh('lock')

    // The last holder's line, left by a run killed outright: its pid now runs another process.
    writeFileSync(
      path,
      `test:e2e (pid ${process.pid}, since 2026-01-01T00:00:00.000Z)\n${process.pid} 1\n`,
    )

    // A new holder that has taken the lock and not yet written its own line.
    const starting = spawn('flock', [path, 'sleep', '30'])

    children.push(starting)
    await until(() => spawnSync('flock', ['--nonblock', path, 'true']).status !== 0)

    expect(holderOf(take(path, 'perf:measure'))).toBe('a run that is just starting')
  })

  it("gives its command's exit code, or 128 and the signal's number, and is free and empty after", async () => {
    const path = fresh('lock')

    expect(await runLocked(path, 'test:e2e', ['sh', '-c', 'exit 3'])).toBe(3)
    expect(await runLocked(path, 'test:e2e', ['sh', '-c', 'kill -TERM $$'])).toBe(143)
    expect(readFileSync(path, 'utf8')).toBe('')
    expect('release' in take(path, 'perf:measure')).toBe(true)
  })

  it("refuses with 75, says who holds it and never starts the second run's command", async () => {
    const path = fresh('lock')
    const started = fresh('started')

    take(path, 'test:e2e')

    const second = holder(path, 'perf:measure', ['touch', started])
    let stderr = ''

    second.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString()
    })

    expect(await exited(second)).toBe(75)
    expect(existsSync(started)).toBe(false)
    expect(stderr).toContain('perf:measure')
    expect(stderr).toContain(`test:e2e (pid ${process.pid}, since`)
  })

  it('passes a SIGTERM to every process of its run and holds the stand until the last has ended, though its command ends first', async () => {
    const path = fresh('lock')
    const [ready, stopping, go] = [fresh('ready'), fresh('stopping'), fresh('go')]
    // The gate's chain in small: a command that dies at the signal (the recorder) above a
    // process that stops slowly (the launcher).
    const launcher = `trap 'touch ${stopping}; ${waitFor(go)}; exit 0' TERM; touch ${ready}; while :; do sleep 0.05; done`
    const first = holder(path, 'test:e2e', ['sh', '-c', `sh -c "${launcher}" & wait`])
    const ended = exited(first)

    await until(() => existsSync(ready))
    first.kill('SIGTERM')
    await until(() => existsSync(stopping))

    expect(holderOf(take(path, 'perf:measure'))).toContain('test:e2e')

    writeFileSync(go, '')

    expect(await ended).toBe(143)
    expect('release' in take(path, 'perf:measure')).toBe(true)
  })

  it('holds the stand after its command has ended until the processes the command left have ended too', async () => {
    const path = fresh('lock')
    const [pidFile, go] = [fresh('pid'), fresh('go')]
    // The command leaves a process behind, once the lock file lists it as part of the run.
    const command = `(${waitFor(go)}) & echo $! > ${pidFile}; until grep -q "^$! " ${path}; do sleep 0.05; done`
    const first = holder(path, 'test:e2e', ['sh', '-c', command])
    const ended = exited(first)
    const left = await pidIn(pidFile)

    await until(() => lists(path, left))
    await Bun.sleep(300)

    expect(holderOf(take(path, 'perf:measure'))).toContain('test:e2e')

    writeFileSync(go, '')

    expect(await ended).toBe(0)
    expect('release' in take(path, 'perf:measure')).toBe(true)
  })

  it('does not wait for a process that leaves its session, as a daemon does', async () => {
    const path = fresh('lock')
    const pidFile = fresh('pid')
    const first = holder(path, 'test:e2e', [
      'sh',
      '-c',
      `setsid sleep 30 < /dev/null > /dev/null 2>&1 & echo $! > ${pidFile}; sleep 0.6`,
    ])
    const daemon = await pidIn(pidFile)

    expect(await exited(first)).toBe(0)
    expect(() => process.kill(daemon, 0)).not.toThrow()
    expect('release' in take(path, 'perf:measure')).toBe(true)
  })

  it('refuses the next run while the run of a holder killed outright goes on, naming its processes, and lets it in once they end', async () => {
    const path = fresh('lock')
    const pidFile = fresh('pid')
    const first = holder(path, 'test:e2e', ['sh', '-c', `echo $$ > ${pidFile}; exec sleep 30`])
    const command = await pidIn(pidFile)

    await until(() => lists(path, command))
    first.kill('SIGKILL')
    await exited(first)

    expect(holderOf(take(path, 'perf:measure'))).toMatch(
      new RegExp(
        `^test:e2e \\(pid ${first.pid}, .*\\), whose run goes on without it: pid ${command} \\(sleep\\)$`,
      ),
    )

    process.kill(command, 'SIGKILL')
    await until(() => {
      try {
        process.kill(command, 0)

        return false
      } catch {
        return true
      }
    })

    expect('release' in take(path, 'perf:measure')).toBe(true)
  })

  it('refuses arguments without a name and a command after `--`, with its usage', () => {
    for (const args of [[], ['test:e2e'], ['test:e2e', '--'], ['test:e2e', 'mcproc']]) {
      const result = spawnSync('bun', [script, ...args], { encoding: 'utf8' })

      expect(result.status).toBe(2)
      expect(result.stderr).toContain('Usage: bun tests/e2e/scripts/stand-lock.ts <name> --')
    }
  })

  it('is taken first by both root commands that restart the stand, under their own names', () => {
    const manifest: unknown = JSON.parse(
      readFileSync(join(import.meta.dir, '..', '..', '..', 'package.json'), 'utf8'),
    )
    const scripts =
      typeof manifest === 'object' && manifest !== null && 'scripts' in manifest
        ? manifest.scripts
        : undefined

    for (const name of ['test:e2e', 'perf:measure']) {
      const script: unknown =
        typeof scripts === 'object' && scripts !== null && name in scripts
          ? Reflect.get(scripts, name)
          : undefined

      expect(script).toStartWith(`bun tests/e2e/scripts/stand-lock.ts ${name} -- mcproc exec `)
    }
  })
})
