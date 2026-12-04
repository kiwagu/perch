import { describe, expect, it } from 'bun:test'

import { KINDS, NAME_FORM, nameRefusal, UNITS } from './form.ts'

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

/** What the refusal names as the problem of a bare number. */
const bare = (token: string): string =>
  `\`${token}\` is a bare number: a number is a word only with its unit after it (30-days).`

/**
 * The names the definition of an area branch's name is proven on, refused, each with what its
 * refusal says is wrong: the old names that prompted it, and one of each way out of the form.
 */
const REFUSED: readonly (readonly [string, string])[] = [
  ['feat/slice-2b-3-load-test', '`2b` reads as a slice or sequence label.'],
  ['feat/slice-1-user-module', bare('1')],
  ['fix/zm16-gateway', "`zm16` is a card's label."],
  [
    'claude/admiring-franklin-dhmrel',
    `\`claude\` is no kind of work: the kind is one of ${KINDS.join(', ')}.`,
  ],
  ['fix/final-review-2', bare('2')],
  ['chore/auto-update-2026-08-17', bare('2026')],
  ['feat/sync-traffic-129a', '`129a` reads as a slice or sequence label.'],
  ['b1', 'it is not one kind and one area joined by one slash.'],
  [
    'feat/Load_Test',
    'its area, `Load_Test`, is not lower-case words joined by hyphens, beginning with a letter.',
  ],
  ['backup/main-base/dev', 'it is not one kind and one area joined by one slash.'],
  [
    'feat feature/load-test',
    `\`feat feature\` is no kind of work: the kind is one of ${KINDS.join(', ')}.`,
  ],
  [
    'feat/load test',
    'its area, `load test`, is not lower-case words joined by hyphens, beginning with a letter.',
  ],
  ['feat/*', 'its area, `*`, is not lower-case words joined by hyphens, beginning with a letter.'],
]

/** The names the definition is proven on that pass, beside this repository's own. */
const PASSING = [
  'chore/e2e-speed',
  'feat/i18n',
  'chore/load-test',
  'chore/perf-budgets',
  'refactor/contract-domain',
  'fix/full-run-receipts',
  'feature/rule-delivery-judge',
  'fix/backup-retention-30-days',
  'feat/logs-since',
  'docs/readme',
]

describe('nameRefusal, over the names of this repository', () => {
  it('passes every area branch whose name is in form', () => {
    expect(IN_FORM.filter((branch) => nameRefusal(branch) !== undefined)).toEqual([])
  })

  it('leaves out main, the contract trunk and every experiment', () => {
    expect(OUTSIDE.filter((branch) => nameRefusal(branch) !== undefined)).toEqual([])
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

describe('nameRefusal, the definition', () => {
  it('refuses each name out of form, saying what is wrong with it', () => {
    for (const [branch, problem] of REFUSED) {
      expect(nameRefusal(branch)).toBe(refusal(branch, problem))
    }
  })

  it('passes each name in form', () => {
    expect(PASSING.filter((branch) => nameRefusal(branch) !== undefined)).toEqual([])
  })

  it('takes every kind of work, and no other', () => {
    expect([...KINDS]).toEqual([
      'feat',
      'feature',
      'fix',
      'chore',
      'docs',
      'refactor',
      'perf',
      'test',
      'build',
      'ci',
    ])
    expect(KINDS.filter((kind) => nameRefusal(`${kind}/load-test`) !== undefined)).toEqual([])
    expect(nameRefusal('feats/load-test')).toBe(
      refusal(
        'feats/load-test',
        `\`feats\` is no kind of work: the kind is one of ${KINDS.join(', ')}.`,
      ),
    )
  })

  it('passes a number with its unit after it, and refuses it without', () => {
    const units = [
      'day',
      'days',
      'hour',
      'hours',
      'minute',
      'minutes',
      'second',
      'seconds',
      'week',
      'weeks',
      'month',
      'months',
      'year',
      'years',
      'ms',
      'kb',
      'mb',
      'gb',
      'px',
      'percent',
    ]

    expect(units).toEqual([...UNITS])
    expect(units.filter((unit) => nameRefusal(`fix/keep-3-${unit}`) !== undefined)).toEqual([])
    expect(nameRefusal('fix/keep-3-items')).toBe(refusal('fix/keep-3-items', bare('3')))
    expect(nameRefusal('fix/keep-days-3')).toBe(refusal('fix/keep-days-3', bare('3')))
  })

  it('passes a word with a digit in it that is no number, label or card label', () => {
    const words = ['feat/api-v2', 'feat/oauth2-login', 'feat/two-2fa', 'chore/s3-backups']

    expect(words.filter((branch) => nameRefusal(branch) !== undefined)).toEqual([])
  })

  it("refuses this repository's card label in any word, written whole", () => {
    expect(nameRefusal('chore/load-zm222')).toBe(
      refusal('chore/load-zm222', "`zm222` is a card's label."),
    )
    expect(nameRefusal('chore/zm-12')).toBe(refusal('chore/zm-12', bare('12')))
    expect(nameRefusal('chore/zmq-bridge')).toBeUndefined()
  })

  it('refuses a name that is not one kind and one area joined by one slash', () => {
    for (const branch of ['load-test', 'feat/load/test', 'feat/', '/load-test']) {
      expect(nameRefusal(branch)).toBe(
        refusal(branch, 'it is not one kind and one area joined by one slash.'),
      )
    }
  })

  it('refuses an area that is not lower-case words joined by hyphens, beginning with a letter', () => {
    for (const area of [
      'Load-test',
      'load_test',
      'load--test',
      '-load',
      'load-',
      'load.test',
      '2fa-codes',
    ]) {
      expect(nameRefusal(`feat/${area}`)).toBe(
        refusal(
          `feat/${area}`,
          `its area, \`${area}\`, is not lower-case words joined by hyphens, beginning with a letter.`,
        ),
      )
    }
  })
})
