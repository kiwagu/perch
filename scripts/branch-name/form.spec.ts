import { describe, expect, it } from 'bun:test'

import { KINDS, NAME_FORM, nameRefusal } from './form.ts'

/**
 * The area branches of this repository on 2026-11-30 whose names are in form: every one the main
 * clone had locally that day, and those on origin.
 */
const IN_FORM = [
  'chore/branch-flow',
  'chore/dev-scripts',
  'chore/e2e-speed',
  'chore/file-size-tiers',
  'chore/flaky-specs',
  'chore/flow-compression',
  'chore/load-test',
  'chore/module-boundaries',
  'chore/module-readmes',
  'chore/one-unit-per-file',
  'chore/perf-budgets',
  'chore/reset-mode',
  'chore/split-into-folders',
  'docs/readme',
  'feat/accounts',
  'feat/app-shell',
  'feat/auth-hardening',
  'feat/caddy-front',
  'feat/contract-first-pass',
  'feat/domain-events',
  'feat/i18n',
  'feat/key-renewal-over-the-socket',
  'feat/local-log-compaction',
  'feat/organisation',
  'feat/pwa',
  'feat/region-caught-up',
  'feat/server-writes',
  'feat/settings',
  'feat/ui-kit',
  'feat/worktree-stands',
  'fix/app-shell',
  'fix/case-insensitive-emails',
  'fix/deterministic-flaky-specs',
  'fix/dev-stand-watchers',
  'fix/full-run-receipts',
  'fix/local-database-edge-cases',
  'fix/peer-id-binding',
  'fix/profile-ux',
  'fix/rollback-recovery',
  'fix/size-ratchet-baseline-from-main',
  'refactor/contract-domain',
  'refactor/gateway-sync-connection-split',
  'refactor/replica-split',
  'refactor/split-size',
]

/** The branches that are no area's, held to no name: main, the contract trunk, the experiments. */
const OUTSIDE = [
  'main',
  'contract/trunk',
  'experiment/engine-round-probe',
  'experiment/engine-round-probe-2',
  'experiment/probe-rubric-zm204',
]

/** What the refusal says of `branch`: `problem`, then the form. */
const refusal = (branch: string, problem: string): string =>
  `${branch} is not an area branch's name: ${problem} An area branch is ${NAME_FORM}.`

describe('nameRefusal, over the names of this repository', () => {
  it('passes every area branch whose name is in form', () => {
    expect(IN_FORM.filter((branch) => nameRefusal(branch) !== undefined)).toEqual([])
  })

  it('leaves out main, the contract trunk and every experiment', () => {
    expect(OUTSIDE.filter((branch) => nameRefusal(branch) !== undefined)).toEqual([])
  })

  it('refuses a slice or sequence label, naming each of its words', () => {
    expect(nameRefusal('feat/slice-2b-3-load-test')).toBe(
      refusal(
        'feat/slice-2b-3-load-test',
        '`2b` and `3` read as a slice or sequence label, a card number or a date.',
      ),
    )
    expect(nameRefusal('feat/slice-1-user-module')).toBe(
      refusal(
        'feat/slice-1-user-module',
        '`1` reads as a slice or sequence label, a card number or a date.',
      ),
    )
  })

  it('refuses a card number', () => {
    expect(nameRefusal('fix/zm16-gateway')).toBe(
      refusal(
        'fix/zm16-gateway',
        '`zm16` reads as a slice or sequence label, a card number or a date.',
      ),
    )
  })

  it("refuses a tool's generated name by its kind", () => {
    expect(nameRefusal('claude/admiring-franklin-dhmrel')).toBe(
      refusal(
        'claude/admiring-franklin-dhmrel',
        `\`claude\` is no kind of work: the kind is one of ${KINDS.join(', ')}.`,
      ),
    )
  })

  it("refuses origin's other old names", () => {
    const old = [
      'feat/slice-2a-gateway-sync',
      'feat/slice-2b-1-organisation',
      'feat/slice-2b-2-abilities',
      'feat/slice-2c-device-sessions',
      'fix/zm16-isolation',
      'fix/zm16-modeling',
      'fix/zm16-replica-hub',
      'fix/zm16-seed',
      'fix/zm16-smoke',
      'fix/zm16-web-coverage',
      'fix/zm16-web-session',
    ]

    expect(old.filter((branch) => nameRefusal(branch) === undefined)).toEqual([])
  })
})

describe('nameRefusal, the form', () => {
  it('refuses a date and a card number written apart', () => {
    for (const branch of ['feat/load-test-2026-11-30', 'chore/ab-12']) {
      expect(nameRefusal(branch)).toContain(
        'as a slice or sequence label, a card number or a date.',
      )
    }
  })

  it('refuses a name that is not one kind and one area joined by one slash', () => {
    for (const branch of ['load-test', 'feat/load/test', 'feat/', '/load-test']) {
      expect(nameRefusal(branch)).toBe(
        refusal(branch, 'it is not one kind and one area joined by one slash.'),
      )
    }
  })

  it('refuses an area that is not lower-case words joined by hyphens', () => {
    for (const area of ['Load-test', 'load_test', 'load--test', '-load', 'load-', 'load.test']) {
      expect(nameRefusal(`feat/${area}`)).toBe(
        refusal(
          `feat/${area}`,
          `its area, \`${area}\`, is not lower-case words joined by hyphens.`,
        ),
      )
    }
  })
})
