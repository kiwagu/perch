import { afterEach, describe, expect, it } from 'bun:test'
import { type SpawnSyncReturns, spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { NAME_FORM } from './form.ts'

const CLI = fileURLToPath(new URL('./cli.ts', import.meta.url))

/**
 * The environment of every process here: without what a git hook would pass on, or the machine's
 * own git configuration and hooks.
 */
const ENV = {
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'))),
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
}

/** The checkouts the tests made, removed after each test. */
const made: string[] = []

afterEach(() => {
  for (const root of made.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

/** Runs git in `cwd` as an author, without signing commits, and returns what it printed. */
function git(cwd: string, ...args: string[]): string {
  const run = spawnSync(
    'git',
    ['-c', 'commit.gpgsign=false', '-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args],
    { cwd, encoding: 'utf8', stdio: 'pipe', env: ENV },
  )

  expect(run.status, `git ${args.join(' ')}: ${run.stderr}`).toBe(0)

  return run.stdout.trim()
}

/** A checkout of its own on `branch`, with one commit, and a change staged for the next. */
function checkout(branch: string): string {
  const root = mkdtempSync(join(tmpdir(), 'branch-name-'))

  made.push(root)
  git(root, 'init', '-q', '-b', branch)
  writeFileSync(join(root, 'notes.md'), 'start\n')
  git(root, 'add', 'notes.md')
  git(root, 'commit', '-q', '--no-verify', '-m', 'start')
  writeFileSync(join(root, 'notes.md'), 'changed\n')
  git(root, 'add', 'notes.md')

  return root
}

/** Runs the check in `root` as the pre-commit hook does, with `env` on top. */
function run(root: string, env: Readonly<Record<string, string>> = {}): SpawnSyncReturns<string> {
  return spawnSync(process.execPath, [CLI], {
    cwd: root,
    encoding: 'utf8',
    stdio: 'pipe',
    env: { ...ENV, ...env },
  })
}

/** What a passing check answers: nothing, and exit 0. */
function passes(result: SpawnSyncReturns<string>): void {
  expect(result.stderr).toBe('')
  expect(result.status).toBe(0)
}

describe('branch-name', () => {
  it("refuses a commit on each of the repository's old names, naming the branch, the form and the rename", () => {
    for (const branch of [
      'feat/slice-2b-3-load-test',
      'feat/slice-1-user-module',
      'fix/zm16-gateway',
      'claude/admiring-franklin-dhmrel',
    ]) {
      const result = run(checkout(branch))

      expect(result.status).toBe(1)
      expect(result.stderr).toStartWith(`branch name: ${branch} is not an area branch's name: `)
      expect(result.stderr).toContain(`An area branch is ${NAME_FORM}.\n`)
      expect(result.stderr).toContain('git branch -m <kind>/<area>')
      expect(result.stderr).toContain(
        'git branch -m <kind>/<area>, then git branch --unset-upstream <kind>/<area>',
      )
    }
  })

  it('reads the name whole, a trailing character git allows in it included', () => {
    const branch = 'feat/load-test\u00a0'
    const result = run(checkout(branch))

    expect(result.status).toBe(1)
    expect(result.stderr).toStartWith(
      `branch name: ${branch} is not an area branch's name: its area, \`load-test\u00a0\`, is not lower-case words`,
    )
  })

  it('lets a commit through on an area branch whose name is in form', () => {
    for (const branch of ['chore/load-test', 'feat/i18n', 'chore/e2e-speed', 'docs/readme']) {
      passes(run(checkout(branch)))
    }
  })

  it('lets a commit through on main, the contract trunk and an experiment', () => {
    for (const branch of ['main', 'contract/trunk', 'experiment/probe-rubric-zm204']) {
      passes(run(checkout(branch)))
    }
  })

  it('lets a commit through on a detached HEAD', () => {
    const root = checkout('fix/zm16-gateway')

    git(root, 'switch', '-q', '--detach')

    passes(run(root))
  })

  it('reads the branch by its full ref, whatever a tag of the same name says', () => {
    const misnamed = checkout('fix/zm16-gateway')

    git(misnamed, 'tag', 'fix/zm16-gateway')

    const refused = run(misnamed)

    expect(refused.status).toBe(1)
    expect(refused.stderr).toStartWith(
      "branch name: fix/zm16-gateway is not an area branch's name: ",
    )

    const named = checkout('chore/load-test')

    git(named, 'tag', 'chore/load-test')

    passes(run(named))
  })

  it('refuses a commit when git cannot tell the branch it is on', () => {
    const root = checkout('chore/load-test')
    const result = run(root, { GIT_DIR: join(root, 'missing') })

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('branch name: git cannot tell the branch this commit is on.')
  })

  it('stops the commit as the pre-commit hook, leaving the branch where it was', () => {
    const root = checkout('feat/slice-1-user-module')
    const hook = join(root, '.git', 'hooks', 'pre-commit')
    const before = git(root, 'rev-parse', 'HEAD')

    writeFileSync(hook, `#!/bin/sh\nexec "${process.execPath}" "${CLI}"\n`)
    chmodSync(hook, 0o755)

    const commit = spawnSync('git', ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'more'], {
      cwd: root,
      encoding: 'utf8',
      stdio: 'pipe',
      env: {
        ...ENV,
        GIT_AUTHOR_NAME: 't',
        GIT_AUTHOR_EMAIL: 't@example.test',
        GIT_COMMITTER_NAME: 't',
        GIT_COMMITTER_EMAIL: 't@example.test',
      },
    })

    expect(commit.status).toBe(1)
    expect(commit.stderr).toContain(
      "branch name: feat/slice-1-user-module is not an area branch's name",
    )
    expect(git(root, 'rev-parse', 'HEAD')).toBe(before)
  })
})
