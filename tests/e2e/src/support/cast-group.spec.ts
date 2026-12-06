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
/** The test signed device A up before the step and signs in devices C onward in it. */
const TEST = { before: ['A'], from: 'C' }
const source = (devices: Scenario['devices'], list = ': A and C onward', opening?: string) => ({
  scenarios: [scenario(devices, list, opening)],
  invariants: INVARIANTS,
})

describe('sizingBrowsersIn', () => {
  it('counts every device the count covers that the test has not signed in before the step', () => {
    expect(sizingBrowsersIn(ID, TEST, source(CAST))).toBe(4)
    expect(sizingBrowsersIn(ID, { before: [], from: 'C' }, source(CAST, ': C onward'))).toBe(5)
    expect(sizingBrowsersIn(ID, TEST, source(CAST, ': C onward'))).toBe(5)
  })
  it('counts the same browsers wherever the cast splits the group from the letters it names', () => {
    const split = { A: 'member', C: 'member', D: 'member', 'E+': 'member' }

    expect(sizingBrowsersIn(ID, TEST, source(split))).toBe(4)
  })
  it("reads the count's list, never the step's subject, however that subject is worded", () => {
    for (const opening of [
      'On devices C onward and with the same account, sign in in turn',
      'On devices D onward and C, sign in in turn, starting with device C',
    ]) {
      expect(sizingBrowsersIn(ID, TEST, source(CAST, ': A and C onward', opening))).toBe(4)
    }
  })
  it('fails at setup when the count covers other devices than those the test signs in', () => {
    const wide = { A: 'member', B: 'member', C: 'member', 'D+': 'member' }

    expect(() => sizingBrowsersIn(ID, TEST, source(CAST, ': A and D onward'))).toThrow(
      'the count of sample/flows/seats does not cover device C, which the test signs in with devices C onward',
    )
    expect(() =>
      sizingBrowsersIn(
        ID,
        TEST,
        source({ A: 'member', C: 'member', D: 'member', 'E+': 'member' }, ': A, C and E onward'),
      ),
    ).toThrow(
      'the count of sample/flows/seats does not cover device D, which the test signs in with devices C onward',
    )
    expect(() => sizingBrowsersIn(ID, TEST, source(wide, ': A and B onward'))).toThrow(
      'the count of sample/flows/seats covers device B, which the test neither signed in before the step nor signs in with devices C onward',
    )
    expect(() => sizingBrowsersIn(ID, TEST, source(wide, ': A, B and C onward'))).toThrow(
      'the count of sample/flows/seats covers device B, which the test neither signed in before the step nor signs in with devices C onward',
    )
  })
  it('fails at setup for a scenario it lacks or whose group the engine sizes not', () => {
    expect(() => sizingBrowsersIn('sample/flows/gone', TEST, source(CAST))).toThrow(
      'no scenario sample/flows/gone',
    )
    expect(() => sizingBrowsersIn(ID, TEST, source(CAST, ''))).toThrow(
      'the engine reads no size of the group of sample/flows/seats',
    )
  })
})
