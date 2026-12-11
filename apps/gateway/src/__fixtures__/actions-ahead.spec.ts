import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { type Contract, loadContract } from '@workspace/ui-contract'

import { actionsAhead } from './actions-ahead'

/**
 * `actionsAhead` names the platform actions a branch's contract declares otherwise than its merge
 * base with `main`: in the pre-commit hook's ahead mode, those it added, changed and removed;
 * outside it, none. The sample is the repository's own contract committed as the base, and the
 * contract now is that one read back and edited.
 */

const ROOT = join(import.meta.dirname, '../../../..')

const ADDED = 'probe.added'

const roots: string[] = []

const isGitVariable = (name: string): boolean => name.startsWith('GIT_')

// Inside a git hook `GIT_DIR` and `GIT_INDEX_FILE` name the real repository, which the engine's
// reads of a ref would take for the sample.
beforeEach(() => {
  for (const name of Object.keys(process.env).filter(isGitVariable)) {
    vi.stubEnv(name, undefined)
  }
})

afterEach(() => {
  vi.unstubAllEnvs()

  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function git(root: string, ...args: string[]): void {
  const identity = ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid']

  execFileSync('git', [...identity, ...args], { cwd: root, stdio: 'ignore', env: process.env })
}

/** A repository whose commit tagged `base` holds the repository's own contract. */
function sample(): string {
  const root = mkdtempSync(join(tmpdir(), 'actions-ahead-'))

  roots.push(root)

  for (const folder of ['contract', 'tests/e2e/scenarios']) {
    cpSync(join(ROOT, folder), join(root, folder), { recursive: true })
  }

  git(root, 'init', '--quiet', '--initial-branch=main')
  git(root, 'add', '--all')
  git(root, 'commit', '--quiet', '-m', 'base')
  git(root, 'tag', 'base')

  return root
}

/** The contract of `root`, read anew so a test may edit it. */
function contractOf(root: string): Contract {
  const { contract, problems } = loadContract(root)

  if (contract === undefined) {
    throw new Error(`the sample does not load: ${JSON.stringify(problems)}`)
  }

  return contract
}

/** The contract of `root` with `edit` made to it: the contract a branch declares now. */
function editedOf(root: string, edit: (contract: Contract) => void): Contract {
  const contract = contractOf(root)

  edit(contract)

  return contract
}

const AHEAD = { CONTRACT_AHEAD: '1', CONTRACT_AHEAD_BASE: 'base' }

/** The three sets of `actionsAhead`, as lists. */
const listed = (ahead: ReturnType<typeof actionsAhead>) => ({
  added: [...ahead.added],
  changed: [...ahead.changed],
  removed: [...ahead.removed],
})

describe('actionsAhead', () => {
  it('names an action the base did not declare added, in the ahead mode', () => {
    const root = sample()
    const contract = editedOf(root, ({ screens: { platform } }) => {
      platform.actions[ADDED] = platform.actions['accounts.unban'] ?? expect.unreachable('unban')
    })

    expect(listed(actionsAhead({ contract, root, env: AHEAD }))).toEqual({
      added: [ADDED],
      changed: [],
      removed: [],
    })
  })

  it('names nothing for the contract the base declared', () => {
    const root = sample()

    expect(listed(actionsAhead({ contract: contractOf(root), root, env: AHEAD }))).toEqual({
      added: [],
      changed: [],
      removed: [],
    })
  })

  it('marks an action changed when a value its params bind is raised, its own lines untouched', () => {
    const root = sample()
    const contract = editedOf(root, ({ screens: { platform } }) => {
      const reason = platform.values?.['ban-reason'] ?? expect.unreachable('ban-reason')

      reason.maxLength = (reason.maxLength ?? 0) + 1
    })

    expect(listed(actionsAhead({ contract, root, env: AHEAD })).changed).toEqual(['accounts.ban'])
  })

  it('marks an action changed when a code is added to it', () => {
    const root = sample()
    const contract = editedOf(root, ({ screens: { platform } }) => {
      const unban = platform.actions['accounts.unban'] ?? expect.unreachable('unban')

      unban.codes = { ...unban.codes, 'own-account': 'the operator may not lift its own ban' }
    })

    expect(listed(actionsAhead({ contract, root, env: AHEAD })).changed).toEqual(['accounts.unban'])
  })

  it('names an action the branch removed', () => {
    const root = sample()
    const contract = editedOf(root, ({ screens: { platform } }) => {
      delete platform.actions['accounts.unban']
    })

    expect(listed(actionsAhead({ contract, root, env: AHEAD }))).toEqual({
      added: [],
      changed: [],
      removed: ['accounts.unban'],
    })
  })

  it.each([
    ['without the ahead mode', {}],
    ['with the ahead mode but no base', { CONTRACT_AHEAD: '1' }],
    ['with the ahead mode and an empty base', { CONTRACT_AHEAD: '1', CONTRACT_AHEAD_BASE: '' }],
    ['with a base but the ahead mode off', { CONTRACT_AHEAD: '0', CONTRACT_AHEAD_BASE: 'base' }],
  ] as const)('names nothing %s, whatever the contract now declares', (_, env) => {
    const root = sample()
    const contract = editedOf(root, ({ screens: { platform } }) => {
      platform.actions[ADDED] = platform.actions['accounts.ban'] ?? expect.unreachable('ban')
      delete platform.actions['accounts.unban']

      const reason = platform.values?.['ban-reason'] ?? expect.unreachable('ban-reason')

      reason.maxLength = (reason.maxLength ?? 0) + 1
    })

    expect(listed(actionsAhead({ contract, root, env }))).toEqual({
      added: [],
      changed: [],
      removed: [],
    })
  })

  it('fails when the base names no commit, rather than letting every action wait', () => {
    const root = sample()

    expect(() =>
      actionsAhead({
        contract: contractOf(root),
        root,
        env: { CONTRACT_AHEAD: '1', CONTRACT_AHEAD_BASE: 'nowhere' },
      }),
    ).toThrow('"nowhere" names no commit')
  })
})
