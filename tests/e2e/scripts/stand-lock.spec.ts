import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test'
import { type ChildProcess, spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { runLocked, type StandLock, standLockPath, takeStandLock } from './stand-lock'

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

  // A holder passes SIGTERM on to its command, so neither outlives the test.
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

/** A fresh lock path of its own for one test. */
function lockFile(): string {
  counter += 1

  return join(scratch, `lock-${counter}`)
}

function take(path: string, name: string): StandLock {
  const lock = takeStandLock(path, name)

  locks.push(lock)

  return lock
}

/** The line of the run that holds the lock, when `lock` was refused. */
function holderOf(lock: StandLock): string | undefined {
  return 'holder' in lock ? lock.holder : undefined
}

/** Waits until `check` holds, five seconds at most. */
async function until(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 5000

  while (!check()) {
    if (Date.now() > deadline) {
      throw new Error('stand-lock.spec: waited five seconds in vain')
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

/** A command that writes its pid into `file`, then runs `script` (sh). */
function noting(file: string, body: string): string[] {
  return ['sh', '-c', `echo $$ > ${file}; ${body}`]
}

async function pidIn(file: string): Promise<number> {
  await until(() => existsSync(file) && readFileSync(file, 'utf8').trim() !== '')

  const pid = Number(readFileSync(file, 'utf8'))

  pids.push(pid)

  return pid
}

function exited(child: ChildProcess): Promise<number | null> {
  return new Promise((resolve) => child.once('exit', (code) => resolve(code)))
}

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
    const path = lockFile()
    const first = holder(path, 'test:e2e', ['sleep', '30'])

    await until(() => existsSync(path) && readFileSync(path, 'utf8').includes('test:e2e'))

    const second = take(path, 'perf:measure')

    expect(holderOf(second)).toMatch(
      new RegExp(`^test:e2e \\(pid ${first.pid}, since \\d{4}-\\d\\d-\\d\\dT[\\d:.]+Z\\)$`),
    )
  })

  it('is free again once its holder is killed outright, though the command it started runs on', async () => {
    const path = lockFile()
    const pidFile = join(scratch, `command-${counter}`)
    const first = holder(path, 'test:e2e', noting(pidFile, 'exec sleep 30'))
    const command = await pidIn(pidFile)

    first.kill('SIGKILL')
    await exited(first)

    expect(() => process.kill(command, 0)).not.toThrow()
    expect('release' in take(path, 'perf:measure')).toBe(true)
  })

  it("gives its command's exit code, or 128 and the signal's number, and is free after", async () => {
    const path = lockFile()

    expect(await runLocked(path, 'test:e2e', ['sh', '-c', 'exit 3'])).toBe(3)
    expect(await runLocked(path, 'test:e2e', ['sh', '-c', 'kill -TERM $$'])).toBe(143)
    expect('release' in take(path, 'perf:measure')).toBe(true)
  })

  it("refuses with 75, says who holds it and never starts the second run's command", async () => {
    const path = lockFile()
    const started = join(scratch, `started-${counter}`)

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

  it('passes SIGTERM to its command and stays held until the command has ended', async () => {
    const path = lockFile()
    const pidFile = join(scratch, `command-${counter}`)
    const first = holder(
      path,
      'test:e2e',
      noting(pidFile, 'trap "sleep 1; exit 7" TERM; while :; do sleep 0.1; done'),
    )

    await pidIn(pidFile)
    first.kill('SIGTERM')
    await Bun.sleep(300)

    expect(holderOf(take(path, 'perf:measure'))).toContain('test:e2e')
    expect(await exited(first)).toBe(7)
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
