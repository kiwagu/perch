import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { CONTRACT_VERSION } from '../anchors'
import { writeContractRepository } from '../contract-repository.fixture'
import { MODEL_FILE, migrate, PLATFORM_FILE, SCREENS_DIR } from '../files'

import { check } from './check'

/** An e2e test naming an anchor the contract does not declare: an unresolved literal. */
const UNKNOWN_ANCHOR = 'no-such-anchor'
const TESTS = 'tests/e2e/src'
const VERSION_NOTE = `the contract is at version 1; this engine reads up to ${CONTRACT_VERSION}`

let root: string
let out: string[]
let err: string[]

/** Runs `check` on the repository, capturing what it prints: its exit code and both streams. */
function run(argv: readonly string[]): { code: number; out: string; err: string } {
  out = []
  err = []

  const code = check(argv)

  return { code, out: out.join('\n'), err: err.join('\n') }
}

/** The fixture at the current version, migrated the way `ui-contract migrate --write` moves it, its work by hand done. */
function writeCurrentRepository(): void {
  writeContractRepository(root)
  migrate(root, { write: true })
  // The work the migration leaves by hand: from version 6 an action's codes are a map.
  const platform = join(root, PLATFORM_FILE)

  writeFileSync(
    platform,
    readFileSync(platform, 'utf8').replace(
      '    codes:\n      - failed\n',
      '    codes:\n      failed: the device cannot reach the server\n',
    ),
  )
}

/** A result of one string past the budget, the other form version 6 refuses. */
const LONG_RESULT = `this device signs out ${'and forgets what it held '.repeat(8).trim()}`

/**
 * The fixture with its result one string past the budget, migrated to the current version with the
 * migration's work by hand left undone: both older forms survive it, the action's codes a list.
 */
function writeMigratedRepositoryInOlderForms(): void {
  writeContractRepository(root)
  const platform = join(root, PLATFORM_FILE)

  writeFileSync(
    platform,
    readFileSync(platform, 'utf8').replace(
      'result: this device signs out\n',
      `result: ${LONG_RESULT}\n`,
    ),
  )
  migrate(root, { write: true })
}

/** An e2e test under `tests/e2e/src` that clicks an anchor the contract does not declare. */
function writeUnknownAnchorTest(): void {
  mkdirSync(join(root, TESTS), { recursive: true })
  writeFileSync(
    join(root, TESTS, 'probe.e2e.spec.ts'),
    `await page.getByTestId('${UNKNOWN_ANCHOR}').click()\n`,
  )
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ui-contract-cli-check-'))
  vi.spyOn(process, 'cwd').mockReturnValue(root)
  vi.spyOn(console, 'log').mockImplementation((...parts: unknown[]) => {
    out.push(parts.join(' '))
  })
  vi.spyOn(console, 'error').mockImplementation((...parts: unknown[]) => {
    err.push(parts.join(' '))
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

describe('check --current', () => {
  it('passes a current contract that is clean, saying nothing of a version', () => {
    writeCurrentRepository()

    expect(run(['--current'])).toMatchObject({ code: 0, err: '' })
  })

  it('still reports a structural problem in a current contract, and exits 1', () => {
    writeCurrentRepository()
    rmSync(join(root, MODEL_FILE))

    const result = run(['--current'])

    expect(result.code).toBe(1)
    expect(result.err).toContain(MODEL_FILE)
  })

  it('fails an outdated contract that is otherwise clean, with the version problem', () => {
    writeContractRepository(root)

    const result = run(['--current'])

    expect(result.code).toBe(1)
    expect(result.err).toContain(VERSION_NOTE)
    expect(result.out).not.toContain(VERSION_NOTE)
  })

  it('runs the consumers check on an outdated contract too: its problems come with the version one', () => {
    writeContractRepository(root)
    writeUnknownAnchorTest()

    const plain = run(['--consumers'])
    const current = run(['--current', '--consumers'])

    expect(plain.code).toBe(1)
    expect(plain.err).toContain(UNKNOWN_ANCHOR)
    expect(current.code).toBe(1)
    expect(current.err).toContain(UNKNOWN_ANCHOR)
    expect(current.err).toContain(VERSION_NOTE)
  })
})

describe('check of a migrated contract that keeps the older forms', () => {
  it('fails on both paths, naming the list of codes and the long result', () => {
    writeMigratedRepositoryInOlderForms()

    for (const argv of [[], ['--current']]) {
      const result = run(argv)

      expect(result.code).toBe(1)
      expect(result.err).toContain('actions["sign-out"].codes')
      expect(result.err).toContain('a list of codes')
      expect(result.err).toContain('actions["sign-out"].result')
      expect(result.err).toContain(`is ${LONG_RESULT.length} characters, past its budget`)
    }
  })
})

describe('check without --current', () => {
  it('passes an outdated contract that is otherwise clean, with the version as a note', () => {
    writeContractRepository(root)

    const result = run([])

    expect(result.code).toBe(0)
    expect(result.err).toBe('')
    expect(result.out).toContain(VERSION_NOTE)
  })
})

/**
 * The current fixture whose row item names `thing`, which gains a `visibility` enum, with a
 * button under the item shown by it, and a view that renders the item without that row fact.
 */
function writeEntryConditionWithoutRowFact(): void {
  writeCurrentRepository()

  const model = join(root, MODEL_FILE)
  const document = JSON.parse(readFileSync(model, 'utf8')) as {
    $defs: { thing: { properties: Record<string, unknown> } }
  }

  document.$defs.thing.properties['visibility'] = {
    type: 'string',
    enum: ['private', 'organisation'],
    default: 'private',
    'x-perch': { crdt: 'none' },
  }
  writeFileSync(model, JSON.stringify(document, null, 2))

  const screen = join(root, SCREENS_DIR, 'sample/$key.yaml')

  writeFileSync(
    screen,
    readFileSync(screen, 'utf8').replace(
      "    dataId: the thing's id\n",
      '    dataId: thing\n  sample.list.draft-button:\n    kind: button\n    entry: { visibility: [ private ] }\n',
    ),
  )
  mkdirSync(join(root, 'apps/web/src'), { recursive: true })
  writeFileSync(
    join(root, 'apps/web/src/thing.tsx'),
    [
      'export const Thing = ({ thing }) => (',
      '  <li data-testid="sample.list.row-item" data-id={thing.id}>',
      '    <button data-testid="sample.list.draft-button" />',
      '  </li>',
      ')',
    ].join('\n'),
  )
}

const ROW_FACT =
  'sample.list.row-item renders no data-row-visibility, which the entry condition of sample.list.draft-button reads'

describe('check --sources and the row facts', () => {
  // The sources are listed by git: the fixture is made a repository of its own, and inside a git
  // hook `GIT_DIR` and `GIT_INDEX_FILE` would name the real one.
  beforeEach(() => {
    for (const name of Object.keys(process.env).filter((key) => key.startsWith('GIT_'))) {
      vi.stubEnv(name, undefined)
    }

    execFileSync('git', ['init', '--quiet'], { cwd: root, stdio: 'ignore' })
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('fails an item that renders no row fact an entry condition under it reads', () => {
    writeEntryConditionWithoutRowFact()

    const { code, err } = run(['--sources'])

    expect(code).toBe(1)
    expect(err).toContain(ROW_FACT)
  })
  it('lets the item lag in ahead mode', () => {
    writeEntryConditionWithoutRowFact()

    const { code, err } = run(['--sources', '--ahead'])

    expect(err).not.toContain(ROW_FACT)
    expect(code).toBe(0)
  })
})
