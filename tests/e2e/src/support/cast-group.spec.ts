import { describe, expect, it } from 'bun:test'

import type { Scenario } from '@workspace/ui-contract'

import { sizingBrowsersIn } from './cast-group'

/** A scenario of the cast `devices` whose one sizing step opens with `opening`, its count `list`. */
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
const CAST = { A: 'member', C: 'member', 'D+': 'member' }
const ID = 'sample/flows/seats'
const source = (devices: Scenario['devices'], list = ': A and C onward', opening?: string) => ({
  scenarios: [scenario(devices, list, opening)],
  invariants: INVARIANTS,
})

describe('sizingBrowsersIn', () => {
  it('counts every device the count covers that the test has not signed in before the step', () => {
    expect(sizingBrowsersIn(ID, ['A'], source(CAST))).toBe(4)
    expect(sizingBrowsersIn(ID, [], source(CAST))).toBe(5)
    expect(sizingBrowsersIn(ID, ['A'], source(CAST, ': C onward'))).toBe(5)
  })
  it('counts the same browsers wherever the cast splits the group from the letters it names', () => {
    const split = { A: 'member', C: 'member', D: 'member', 'E+': 'member' }

    expect(sizingBrowsersIn(ID, ['A'], source(split))).toBe(4)
  })
  it("reads the count's list, never the step's subject, however that subject is worded", () => {
    for (const opening of [
      'On devices C onward and with the same account, sign in in turn',
      'On devices D onward and C, sign in in turn, starting with device C',
    ]) {
      expect(sizingBrowsersIn(ID, ['A'], source(CAST, ': A and C onward', opening))).toBe(4)
    }
  })
  it('fails at setup for a scenario it lacks or whose group the engine sizes not', () => {
    expect(() => sizingBrowsersIn('sample/flows/gone', ['A'], source(CAST))).toThrow(
      'no scenario sample/flows/gone',
    )
    expect(() => sizingBrowsersIn(ID, ['A'], source(CAST, ''))).toThrow(
      'the engine reads no size of the group of sample/flows/seats',
    )
  })
})
