import { describe, expect, it } from 'bun:test'

import type { Scenario } from '@workspace/ui-contract'

import { sizingBrowsersIn } from './cast-group'

/** A scenario of the cast `devices` whose one step, opening on C onward, ends its count with `list`. */
const scenario = (devices: Scenario['devices'], list: string): Scenario => ({
  id: 'sample/flows/seats',
  title: 'Seats',
  tags: ['full'],
  devices,
  where: '[screen:sample]',
  data: {},
  scenario: 'Every seat is taken.',
  steps: [`On devices C onward in turn, sign in, until [invariant:seat-limit.limit] are${list}`],
  expected: ['Every seat is taken'],
})

const INVARIANTS = { 'seat-limit': { values: { limit: 5 } } }
const source = (devices: Scenario['devices'], list = ': A and C onward') => ({
  scenarios: [scenario(devices, list)],
  invariants: INVARIANTS,
})

describe('sizingBrowsersIn', () => {
  it('counts every browser the sizing step signs in, its group as many as the engine sizes it', () => {
    expect(
      sizingBrowsersIn('sample/flows/seats', source({ A: 'member', C: 'member', 'D+': 'member' })),
    ).toBe(4)
  })
  it('counts the same browsers wherever the cast splits the group from the letters it names', () => {
    const split = { A: 'member', C: 'member', D: 'member', 'E+': 'member' }

    expect(sizingBrowsersIn('sample/flows/seats', source(split))).toBe(4)
  })
  it('fails at setup for a scenario it lacks or whose group the engine sizes not', () => {
    expect(() =>
      sizingBrowsersIn('sample/flows/gone', { scenarios: [], invariants: INVARIANTS }),
    ).toThrow('no scenario sample/flows/gone')
    expect(() =>
      sizingBrowsersIn(
        'sample/flows/seats',
        source({ A: 'member', C: 'member', 'D+': 'member' }, ''),
      ),
    ).toThrow('the engine reads no size of the group of sample/flows/seats')
  })
})
