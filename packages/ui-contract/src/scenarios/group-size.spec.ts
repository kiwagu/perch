import { describe, expect, it } from 'vitest'

import { countedIn, groupSizeOf, sizingOf } from './group-size'

/** The device limit's cast: device A signs up, device B signs in past the limit, C onward fill it. */
const CAST = { A: 'identity', B: 'identity', C: 'guest', 'D+': 'identity' }

/** A sizing step of the device limit, with the counted devices `list` after its colon. */
const step = (list: string): string =>
  `On devices C onward in turn, sign in, until the account is signed in on [invariant:device-limit.limit] devices${list}`

const INVARIANTS = { 'device-limit': { rule: 'At most {limit}.', values: { limit: 10 } } }

describe('countedIn', () => {
  it('reads the letters a list counts alone and the letter it counts onward from', () => {
    expect(countedIn(' A and C onward')).toEqual({ letters: ['A'], onward: 'C' })
    expect(countedIn(' A, B and D onward')).toEqual({ letters: ['A', 'B'], onward: 'D' })
    expect(countedIn(' C onward')).toEqual({ letters: [], onward: 'C' })
    expect(countedIn(' A and C')).toEqual({ letters: ['A', 'C'], onward: undefined })
  })
  it('reads no other form, and none that does not open with one space after the colon', () => {
    for (const list of [
      '',
      ' ',
      'A and C onward',
      '  A and C onward',
      ' A, C onward',
      ' A and B and C onward',
      ' A to C onward',
      ' a and c',
      ' C onward and A',
    ]) {
      expect(countedIn(list)).toBeUndefined()
    }
  })
})

describe('sizingOf', () => {
  it('sizes the group: the count, less the letters listed and the letters from the onward one to before the group', () => {
    expect(sizingOf(CAST, step(': A and C onward'), 10)).toEqual({ size: 8, problems: [] })
    expect(sizingOf(CAST, step(': A, B and C onward'), 10)).toEqual({ size: 7, problems: [] })
    expect(sizingOf(CAST, step(': A and D onward'), 10)).toEqual({ size: 9, problems: [] })
    expect(sizingOf(CAST, step(': B onward'), 10)).toEqual({ size: 8, problems: [] })
  })
  it('refuses a group that would hold no device at the contract value', () => {
    expect(sizingOf(CAST, step(': A and C onward'), 3)).toEqual({ size: 1, problems: [] })
    expect(sizingOf(CAST, step(': A and C onward'), 2).problems).toEqual([
      'sizes the group D+ to 0 devices: [invariant:device-limit.limit] is 2, less the 2 devices the step counts before the group (A, C); a group holds one device at least',
    ])
    expect(sizingOf(CAST, step(': A, B and C onward'), 1).problems).toEqual([
      'sizes the group D+ to -2 devices: [invariant:device-limit.limit] is 1, less the 3 devices the step counts before the group (A, B, C); a group holds one device at least',
    ])
  })
  it('refuses a step that lists no counted devices', () => {
    expect(sizingOf(CAST, step(''), 10)).toEqual({
      size: undefined,
      problems: [
        'ends its count with no list of the devices it counts: ": " and letters of the cast joined by ", " and " and ", the last "<X> onward", X at or before D',
      ],
    })
  })
  it("reads no size from a count that is no number, the reference's own problem", () => {
    expect(sizingOf(CAST, step(': A and C onward'), undefined)).toEqual({
      size: undefined,
      problems: [],
    })
  })
  it('names a list that is no list of devices', () => {
    expect(sizingOf(CAST, step(': every other device'), 10)).toEqual({
      size: undefined,
      problems: [
        'ends its count with ": every other device", no list of the devices it counts: ": " and letters of the cast joined by ", " and " and ", the last "<X> onward", X at or before D',
      ],
    })
    expect(sizingOf(CAST, step(':A and C onward'), 10).problems).toEqual([
      'ends its count with ":A and C onward", no list of the devices it counts: ": " and letters of the cast joined by ", " and " and ", the last "<X> onward", X at or before D',
    ])
  })
  it('names each letter the list counts wrongly', () => {
    const problems = (list: string) => sizingOf(CAST, step(`: ${list}`), 10).problems

    expect(problems('A and C')).toEqual([
      'counts no "<X> onward", X at or before D: the count says nothing of the group D+',
    ])
    expect(
      sizingOf({ A: 'identity', C: 'guest', 'D+': 'identity' }, step(': A, B and C onward'), 10)
        .problems,
    ).toEqual(['counts device B, which is no device of the cast'])
    expect(
      sizingOf({ A: 'identity', C: 'guest', 'D+': 'identity' }, step(': A and B onward'), 10)
        .problems,
    ).toEqual(['counts device B, which is no device of the cast'])
    expect(problems('A, A and C onward')).toEqual(['counts device A twice'])
    expect(problems('A, C and C onward')).toEqual(['counts device C twice'])
    expect(problems('A, E and C onward')).toEqual([
      'counts device E alone, inside the group D+: the count reaches the group as "<X> onward", X at or before D',
    ])
    expect(problems('A and E onward')).toEqual([
      'counts devices E onward, inside the group D+: the count reaches the group as "<X> onward", X at or before D',
    ])
  })
})

describe('groupSizeOf', () => {
  it("sizes a scenario's group at the contract's values", () => {
    const scenario = { devices: CAST, steps: ['On device A, sign up', step(': A and C onward')] }

    expect(groupSizeOf(scenario, INVARIANTS)).toBe(8)
    expect(groupSizeOf(scenario, { 'device-limit': { values: { limit: 12 } } })).toBe(10)
  })
  it('gives no size where the scenario says none', () => {
    const sized = step(': A and C onward')

    expect(groupSizeOf({ devices: { A: 'identity' }, steps: [sized] }, INVARIANTS)).toBeUndefined()
    expect(groupSizeOf({ devices: CAST, steps: [step('')] }, INVARIANTS)).toBeUndefined()
    expect(groupSizeOf({ devices: CAST, steps: [sized, sized] }, INVARIANTS)).toBeUndefined()
    expect(groupSizeOf({ devices: CAST, steps: [step(': A and C')] }, INVARIANTS)).toBeUndefined()
    expect(groupSizeOf({ devices: CAST, steps: [sized] }, {})).toBeUndefined()
    expect(
      groupSizeOf(
        { devices: CAST, steps: [sized] },
        { 'device-limit': { values: { limit: '1m' } } },
      ),
    ).toBeUndefined()
    expect(
      groupSizeOf({ devices: CAST, steps: [sized] }, { 'device-limit': { values: { limit: 2 } } }),
    ).toBeUndefined()
  })
})
