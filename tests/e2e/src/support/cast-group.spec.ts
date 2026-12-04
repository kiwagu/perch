import { describe, expect, it } from 'bun:test'

import type { Scenario } from '@workspace/ui-contract'

import { groupSizeIn } from './cast-group'

/** A scenario of the cast A, C, D+ whose one step ends its count with `list`. */
const scenario = (list: string): Scenario => ({
  id: 'sample/flows/seats',
  title: 'Seats',
  tags: ['full'],
  devices: { A: 'member', C: 'member', 'D+': 'member' },
  where: '[screen:sample]',
  data: {},
  scenario: 'Every seat is taken.',
  steps: [`On devices C onward in turn, sign in, until [invariant:seat-limit.limit] are${list}`],
  expected: ['Every seat is taken'],
})

const INVARIANTS = { 'seat-limit': { values: { limit: 5 } } }

describe('groupSizeIn', () => {
  it("reads the group's size at the contract's value", () => {
    const source = { scenarios: [scenario(': A and C onward')], invariants: INVARIANTS }

    expect(groupSizeIn('sample/flows/seats', source)).toBe(3)
  })
  it('fails at setup for a scenario it lacks or whose group the engine sizes not', () => {
    expect(() =>
      groupSizeIn('sample/flows/gone', { scenarios: [], invariants: INVARIANTS }),
    ).toThrow('no scenario sample/flows/gone')
    expect(() =>
      groupSizeIn('sample/flows/seats', { scenarios: [scenario('')], invariants: INVARIANTS }),
    ).toThrow('the engine reads no size of the group of sample/flows/seats')
  })
})
