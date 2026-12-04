import { afterAll, afterEach, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test'
import { type ChildProcess, spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { groupRuns, startOf } from './process-group'
import { runHolding, runLocked, type StandLock, standLockPath, takeStandLock } from './stand-lock'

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

const locks: StandLock[] = []
const holders: ChildProcess[] = []
const groups: number[] = []
const pids: number[] = []
const stops: string[] = []

/** Sends `signal` to `pid`, or to the group `-pid`, when it still runs. */
function signal(pid: number, name: NodeJS.Signals): void {
  try {
    process.kill(pid, name)
  } catch {
    // already ended
  }
}

afterEach(() => {
  for (const stop of stops.splice(0)) {
    writeFileSync(stop, '')
  }

  for (const lock of locks.splice(0)) {
    if ('release' in lock) {
      lock.release()
    }
  }

  // A holder passes SIGTERM on to its run; the runs' own groups go too, whatever a test left.
  for (const child of holders.splice(0)) {
    child.kill('SIGTERM')
  }

  for (const group of groups.splice(0)) {
    signal(-group, 'SIGKILL')
  }

  for (const pid of pids.splice(0)) {
    signal(pid, 'SIGKILL')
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

  holders.push(child)

  return child
}

/** Where a holder's start may be cut short, in its order. */
type Step = 'locked' | 'spawned' | 'recorded' | 'running'

/**
 * Another process that runs `command` under the lock at `path` as `test:e2e` and kills itself
 * outright (SIGKILL) at `step` of its start: once it holds the lock, once its command's process
 * group is there but not yet in the lock file, or once it is; at `running` the test kills it. It
 * writes the group into `groupFile` as soon as it has one.
 */
function killedAt(step: Step, path: string, command: readonly string[], groupFile: string) {
  const source = `import { writeFileSync } from 'node:fs'
import { runHolding, takeStandLock } from ${JSON.stringify(script)}
const step = ${JSON.stringify(step)}
const die = () => process.kill(process.pid, 'SIGKILL')
const lock = takeStandLock(${JSON.stringify(path)}, 'test:e2e')
if (!('release' in lock)) process.exit(75)
if (step === 'locked') die()
process.exit(await runHolding({
  release: lock.release,
  group: (id) => {
    writeFileSync(${JSON.stringify(groupFile)}, String(id))
    if (step === 'spawned') die()
    const recorded = lock.group(id)
    if (step === 'recorded') die()
    return recorded
  },
}, 'test:e2e', ${JSON.stringify(command)}))`
  const child = spawn('bun', ['-e', source], { stdio: ['ignore', 'ignore', 'pipe'] })

  holders.push(child)

  return child
}

/** The process group the lock file at `path` records for its run, once it does. */
async function groupIn(path: string): Promise<number> {
  const recorded = () => /^group (\d+) \d+$/m.exec(readFileSync(path, 'utf8'))?.[1]

  await until(() => existsSync(path) && recorded() !== undefined)

  const group = Number(recorded())

  groups.push(group)

  return group
}

/** The pid a test's command wrote into `file`, to be killed after the test. */
async function pidIn(file: string): Promise<number> {
  await until(() => existsSync(file) && readFileSync(file, 'utf8').trim() !== '')

  const pid = Number(readFileSync(file, 'utf8'))

  pids.push(pid)

  return pid
}

/** Whether `pid` still runs: one that has ended and waits to be collected does not. */
function runs(pid: number): boolean {
  return startOf(pid) !== undefined
}

/**
 * A run that hands itself on from process to process, each starting the next and ending at
 * once, until the file `stop` appears: a reading of /proc may catch none of them. Each process
 * touches `started`, so a test knows the run has begun.
 */
function handingOn(stop: string, started: string): string[] {
  const relay = fresh('relay')

  stops.push(stop)
  writeFileSync(relay, `touch ${started}\n[ -e ${stop} ] && exit 0\nsh ${relay} &\n`)

  return ['sh', relay]
}

function exited(child: ChildProcess): Promise<number | null> {
  return new Promise((resolve) => child.once('exit', (code) => resolve(code)))
}

/** A shell loop that waits for `file` to appear. */
const waitFor = (file: string) => `until [ -e ${file} ]; do sleep 0.05; done`

/** A shell script in a file of its own, for the commands that quote too deep to inline. */
function shellScript(text: string): string {
  const file = fresh('script')

  writeFileSync(file, text)

  return file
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
    const path = fresh('lock')
    const first = holder(path, 'test:e2e', ['sleep', '30'])

    await groupIn(path)

    const second = take(path, 'perf:measure')

    expect(holderOf(second)).toMatch(
      new RegExp(`^test:e2e \\(pid ${first.pid}, since \\d{4}-\\d\\d-\\d\\dT[\\d:.]+Z\\)$`),
    )
  })

  it('names no ended holder while a new one has not named itself yet', async () => {
    const path = fresh('lock')

    // The last holder's line, left by a run killed outright: its pid now runs another process.
    writeFileSync(
      path,
      `test:e2e (pid ${process.pid}, since 2026-01-01T00:00:00.000Z)\n${process.pid} 1\n`,
    )

    // A new holder that has taken the lock and not yet written its own line.
    const starting = spawn('flock', [path, 'sleep', '30'])

    holders.push(starting)
    await until(() => spawnSync('flock', ['--nonblock', path, 'true']).status !== 0)

    expect(holderOf(take(path, 'perf:measure'))).toBe('another run, which has not named itself yet')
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

  it('stops a process its run starts while stopping, as a launcher starting its next command does', async () => {
    const path = fresh('lock')
    const [ready, late] = [fresh('ready'), fresh('late')]
    // At the signal the command starts one more process and ends at once.
    const command = shellScript(
      `trap 'sleep 30 & echo $! > ${late}; exit 143' TERM\ntouch ${ready}\nwhile :; do sleep 0.05; done\n`,
    )
    const first = holder(path, 'test:e2e', ['sh', command])
    const ended = exited(first)

    await groupIn(path)
    await until(() => existsSync(ready))
    first.kill('SIGTERM')

    const started = await pidIn(late)

    expect(await ended).toBe(143)
    await until(() => !runs(started))
    expect('release' in take(path, 'perf:measure')).toBe(true)
  })

  it('holds the stand while a process its run started while stopping goes on, and lets it go once that has ended', async () => {
    const path = fresh('lock')
    const [ready, late, go] = [fresh('ready'), fresh('late'), fresh('go')]
    // At the signal the command starts one more process, which does not stop at a SIGTERM.
    const command = shellScript(
      `trap 'trap "" TERM; sh -c "${waitFor(go)}" & echo $! > ${late}; exit 143' TERM\ntouch ${ready}\nwhile :; do sleep 0.05; done\n`,
    )
    const first = holder(path, 'test:e2e', ['sh', command])
    const ended = exited(first)

    await groupIn(path)
    await until(() => existsSync(ready))
    first.kill('SIGTERM')
    await pidIn(late)
    await Bun.sleep(300)

    expect(holderOf(take(path, 'perf:measure'))).toContain('test:e2e')

    writeFileSync(go, '')

    expect(await ended).toBe(143)
    expect('release' in take(path, 'perf:measure')).toBe(true)
  })

  it('holds the stand after its command has ended until the processes the command left have ended too', async () => {
    const path = fresh('lock')
    const [pidFile, go] = [fresh('pid'), fresh('go')]
    const first = holder(path, 'test:e2e', ['sh', '-c', `(${waitFor(go)}) & echo $! > ${pidFile}`])
    const ended = exited(first)

    await groupIn(path)
    await pidIn(pidFile)
    await Bun.sleep(300)

    expect(holderOf(take(path, 'perf:measure'))).toContain('test:e2e')

    writeFileSync(go, '')

    expect(await ended).toBe(0)
    expect('release' in take(path, 'perf:measure')).toBe(true)
  })

  it('holds the stand while its run hands itself on from process to process after its command has ended', async () => {
    const path = fresh('lock')
    const [stop, started] = [fresh('stop'), fresh('started')]
    const first = holder(path, 'test:e2e', handingOn(stop, started))
    const ended = exited(first)

    await groupIn(path)
    await until(() => existsSync(started))
    await Bun.sleep(1500)

    expect(first.exitCode).toBeNull()
    expect(holderOf(take(path, 'perf:measure'))).toContain('test:e2e')

    writeFileSync(stop, '')

    expect(await ended).toBe(0)
    expect('release' in take(path, 'perf:measure')).toBe(true)
  })

  it('does not wait for a process that leaves its run, as a daemon does', async () => {
    const path = fresh('lock')
    const pidFile = fresh('pid')
    const first = holder(path, 'test:e2e', [
      'sh',
      '-c',
      `setsid sleep 30 < /dev/null > /dev/null 2>&1 & echo $! > ${pidFile}; sleep 0.6`,
    ])
    const daemon = await pidIn(pidFile)

    expect(await exited(first)).toBe(0)
    expect(runs(daemon)).toBe(true)
    expect('release' in take(path, 'perf:measure')).toBe(true)
  })

  it('refuses the next run while the run of a holder killed outright goes on, naming its processes, and lets it in once they all end', async () => {
    const path = fresh('lock')
    const [leafFile, middleFile] = [fresh('leaf'), fresh('middle')]
    const first = holder(path, 'test:e2e', [
      'sh',
      '-c',
      `sleep 30 & echo $! > ${leafFile}; echo $$ > ${middleFile}; wait`,
    ])
    const group = await groupIn(path)
    const leaf = await pidIn(leafFile)
    const middle = await pidIn(middleFile)

    first.kill('SIGKILL')
    await exited(first)

    expect(holderOf(take(path, 'perf:measure'))).toMatch(
      new RegExp(
        `^test:e2e \\(pid ${first.pid}, .*\\), whose run goes on without it in process group ${group}: .*pid ${leaf} \\(sleep\\)`,
      ),
    )

    // The process the holder started ends; one it started in turn, never recorded, goes on.
    signal(middle, 'SIGKILL')
    await until(() => !runs(middle))

    expect(holderOf(take(path, 'perf:measure'))).toContain(`pid ${leaf} (sleep)`)

    // The group is empty only once its last process is collected, as the kernel tells.
    signal(leaf, 'SIGKILL')
    await until(() => !groupRuns(group))

    expect('release' in take(path, 'perf:measure')).toBe(true)
  })

  it('refuses the next run while the run of a holder killed outright hands itself on from process to process', async () => {
    const path = fresh('lock')
    const [stop, started] = [fresh('stop'), fresh('started')]
    const first = holder(path, 'test:e2e', handingOn(stop, started))
    const group = await groupIn(path)

    // The group is recorded before its command goes: killed in between, the holder leaves no run.
    await until(() => existsSync(started))
    first.kill('SIGKILL')
    await exited(first)

    for (let look = 0; look < 20; look += 1) {
      expect(holderOf(take(path, 'perf:measure'))).toContain(
        `whose run goes on without it in process group ${group}`,
      )
      await Bun.sleep(50)
    }

    writeFileSync(stop, '')
    await until(() => !groupRuns(group))

    expect('release' in take(path, 'perf:measure')).toBe(true)
  })

  // A start cut short before the holder has recorded its run's group and let the command go
  // leaves no run: the command never starts, and the next run goes. Once the command runs, its
  // group is recorded, and the next run is refused while it goes on.
  it.each([
    ['locked', false],
    ['spawned', false],
    ['recorded', false],
    ['running', true],
  ] as const)(
    'never lets the next run in beside the run of a holder killed outright at its start, %s',
    async (step, runs) => {
      const path = fresh('lock')
      const [started, go, groupFile] = [fresh('started'), fresh('go'), fresh('group')]

      stops.push(go)

      const first = killedAt(
        step,
        path,
        ['sh', '-c', `touch ${started}; ${waitFor(go)}`],
        groupFile,
      )
      const ended = exited(first)

      if (step === 'running') {
        await until(() => existsSync(started))
        first.kill('SIGKILL')
      }

      await ended

      const group = step === 'locked' ? undefined : await pidIn(groupFile)
      // What the killed holder left in the lock file: its own line, and its group once recorded.
      const [line = '', , record = ''] = readFileSync(path, 'utf8').split('\n')

      expect(first.signalCode).toBe('SIGKILL')
      expect(line).toStartWith(`test:e2e (pid ${first.pid}, since `)
      expect(record).toMatch(
        step === 'recorded' || step === 'running' ? new RegExp(`^group ${group} \\d+$`) : /^$/,
      )
      groups.push(...(group === undefined ? [] : [group]))
      // Settled: the command has started, or nothing of the run is left that could start it.
      await until(() => existsSync(started) || group === undefined || !groupRuns(group))

      const next = take(path, 'perf:measure')

      expect(existsSync(started)).toBe(runs)

      if (runs) {
        expect(holderOf(next)).toMatch(
          new RegExp(
            `^test:e2e \\(pid ${first.pid}, .*\\), whose run goes on without it in process group ${group}: `,
          ),
        )
      } else {
        expect('release' in next).toBe(true)
      }
    },
  )

  it("never starts the command when its group's start cannot be recorded, and lets the stand go once the group has ended", async () => {
    const path = fresh('lock')
    const started = fresh('started')
    const lock = takeStandLock(path, 'test:e2e')

    if (!('release' in lock)) {
      throw new Error('stand-lock.spec: a fresh lock was refused')
    }

    // A group recorded without its start would read later as a number taken anew.
    const unrecorded = { group: () => false, release: lock.release }

    expect(await runHolding(unrecorded, 'test:e2e', ['touch', started])).toBe(1)
    expect(existsSync(started)).toBe(false)
    expect('release' in take(path, 'perf:measure')).toBe(true)
  })

  it('takes the group a holder killed outright recorded for its own, unless its number now belongs to another', () => {
    const path = fresh('lock')
    // Another process group, under the number of the one recorded.
    const other = spawn('sleep', ['30'], { detached: true, stdio: 'ignore' })

    if (other.pid === undefined) {
      throw new Error('stand-lock.spec: sleep did not start')
    }

    groups.push(other.pid)

    const ended = `test:e2e (pid ${process.pid}, since 2026-01-01T00:00:00.000Z)\n${process.pid} 1\n`

    writeFileSync(path, `${ended}group ${other.pid} ${startOf(other.pid)}\n`)

    expect(holderOf(take(path, 'perf:measure'))).toContain(`pid ${other.pid} (sleep)`)

    writeFileSync(path, `${ended}group ${other.pid} 1\n`)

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
