import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { type Contract, loadContract } from '@workspace/ui-contract'

import type { Ahead } from './actions-ahead'
import { bindingProblems, procedureCases } from './platform-bindings'

/**
 * The one policy both specs of the platform's actions follow, in the full mode (every set of
 * `Ahead` empty) and in a branch's ahead mode: which bindings fail check 1, and which procedures
 * checks 2 to 6 compare.
 */

const ROOT = join(import.meta.dirname, '../../../..')

/** The repository's contract, read anew so a test may edit it. */
function contractNow(): Contract {
  const { contract, problems } = loadContract(ROOT)

  if (contract === undefined) {
    throw new Error(`the contract does not load: ${JSON.stringify(problems)}`)
  }

  return contract
}

const FULL: Ahead = { added: new Set(), changed: new Set(), removed: new Set() }

/** The ahead mode with `sets` named, the others empty. */
const ahead = (sets: Partial<Record<keyof Ahead, readonly string[]>>): Ahead => ({
  added: new Set(sets.added),
  changed: new Set(sets.changed),
  removed: new Set(sets.removed),
})

/** A small world of bindings: `a` routed, `b` a procedure, `c` the client's own. */
const WORLD = {
  declared: ['a', 'b', 'c'],
  routes: ['a'],
  procedures: ['b'],
  clientOnly: ['c'],
}

describe('bindingProblems', () => {
  it('finds nothing when each action is bound once', () => {
    expect(bindingProblems({ ...WORLD, ahead: FULL })).toEqual([])
  })

  it('lets an action the branch added wait for its binding in the ahead mode alone', () => {
    const added = { ...WORLD, declared: [...WORLD.declared, 'd'] }

    expect(bindingProblems({ ...added, ahead: ahead({ added: ['d'] }) })).toEqual([])
    expect(bindingProblems({ ...added, ahead: FULL })).toEqual(['d is bound nowhere'])
  })

  it('lets the procedure of an action the branch removed be served in the ahead mode alone', () => {
    const served = { ...WORLD, procedures: [...WORLD.procedures, 'gone'] }

    expect(bindingProblems({ ...served, ahead: ahead({ removed: ['gone'] }) })).toEqual([])
    expect(bindingProblems({ ...served, ahead: FULL })).toEqual([
      'a procedure binds gone, which the contract does not declare',
    ])
  })

  it.each([
    ['a route', { routes: [...WORLD.routes, 'x'] }, 'a route binds x'],
    ["a client's own entry", { clientOnly: [...WORLD.clientOnly, 'x'] }, "a client's own binds x"],
  ])('fails %s that names no declared action, in both modes', (_, extra, problem) => {
    for (const mode of [FULL, ahead({ removed: ['x'] })]) {
      expect(bindingProblems({ ...WORLD, ...extra, ahead: mode })).toEqual([
        `${problem}, which the contract does not declare`,
      ])
    }
  })

  it('fails an action bound twice, a route and a procedure, in both modes', () => {
    for (const mode of [FULL, ahead({ added: ['a'], changed: ['a'] })]) {
      expect(
        bindingProblems({ ...WORLD, procedures: [...WORLD.procedures, 'a'], ahead: mode }),
      ).toEqual(['a is bound 2 times: route, procedure'])
    }
  })
})

describe('procedureCases', () => {
  const contract = contractNow()
  const full = procedureCases(contract, FULL)

  it("compares every action a procedure serves at the full gate, and probes its params' bounds", () => {
    expect(full.actions).toContain('accounts.ban')
    expect(full.probes.some((probe) => probe.action === 'accounts.ban')).toBe(true)
    expect(full.actions).not.toContain('sign-in')
  })

  it.each([
    ['added', ahead({ added: ['accounts.ban'] })],
    ['changed', ahead({ changed: ['accounts.ban'] })],
  ])('leaves out an action the branch %s in the ahead mode, its probes with it', (_, mode) => {
    const cases = procedureCases(contract, mode)

    expect(cases.actions).not.toContain('accounts.ban')
    expect(cases.probes.filter((probe) => probe.action === 'accounts.ban')).toEqual([])
    expect(cases.actions).toEqual(full.actions.filter((action) => action !== 'accounts.ban'))
  })

  it('compares an unchanged action in both modes', () => {
    expect(procedureCases(contract, ahead({ changed: ['accounts.ban'] })).actions).toContain(
      'accounts.unban',
    )
  })

  it('never asks a sample of a bound no fixture breaks for an action the branch changed, and does at the full gate', () => {
    const patterned = contractNow()
    const search =
      patterned.screens.platform.values?.['account-search'] ??
      expect.unreachable('the account-search value')

    search.pattern = '^[a-z]+$'

    expect(procedureCases(patterned, ahead({ changed: ['accounts.list'] })).actions).not.toContain(
      'accounts.list',
    )
    expect(() => procedureCases(patterned, FULL)).toThrow(
      'no text breaks the pattern of the value account-search',
    )
  })
})
