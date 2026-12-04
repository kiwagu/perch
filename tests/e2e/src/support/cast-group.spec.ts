import { describe, expect, it } from 'bun:test'

import type { Scenario } from '@workspace/ui-contract'

import { sizingBrowsersIn } from './cast-group'

/** A scenario of the cast `devices` whose one step, opening on C onward, ends its count with `list`. */
const scenario = (
  devices: Scenario['devices'],
  list: string,
  opening = 'On devices C onward in turn, sign in',
): Scenario => ({
  id: 'sample/flows/seats',
  title: 'Seats',
  tags: ['full'],
  devices,
  where: '[screen:sample]',
  data: {},
  scenario: 'Every seat is taken.',
  steps: [`${opening}, until [invariant:seat-limit.limit] are${list}`],
  expected: ['Every seat is taken'],
})

const INVARIANTS = { 'seat-limit': { values: { limit: 5 } } }
const source = (devices: Scenario['devices'], list = ': A and C onward', opening?: string) => ({
  scenarios: [scenario(devices, list, opening)],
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
  it('counts from the letter the sizing step opens onward from, however the rest of its subject reads', () => {
    const cast = { A: 'member', C: 'member', 'D+': 'member' }

    expect(
      sizingBrowsersIn(
        'sample/flows/seats',
        source(
          cast,
          ': A and C onward',
          'On devices C onward and with the same account, sign in in turn',
        ),
      ),
    ).toBe(4)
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
