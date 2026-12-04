import { describe, expect, it } from 'vitest'

import { countClauseOf, stopCountOf } from './cast'

/** A sizing step of the device limit, in the form before its counted list. */
const BEFORE =
  'On devices C onward in turn, sign in, until the account is signed in on [invariant:device-limit.limit] devices'

const LIMIT = {
  kind: 'invariant',
  value: 'device-limit.limit',
  raw: '[invariant:device-limit.limit]',
}

describe('countClauseOf', () => {
  it('reads the count a text ends at, and what follows its colon as written', () => {
    expect(countClauseOf(`${BEFORE}: A and C onward`)).toEqual({
      count: LIMIT,
      list: ' A and C onward',
    })
    expect(countClauseOf(`${BEFORE}: A, B and D onward`)).toEqual({
      count: LIMIT,
      list: ' A, B and D onward',
    })
    expect(stopCountOf(`${BEFORE}: A and C onward`)).toEqual(LIMIT)
  })
  it('reads the form before the list with no counted devices', () => {
    expect(countClauseOf(BEFORE)).toEqual({ count: LIMIT, list: undefined })
  })
  it('keeps a list that is no list of devices, for the check to name', () => {
    expect(countClauseOf(`${BEFORE}: every one of them`)).toEqual({
      count: LIMIT,
      list: ' every one of them',
    })
    expect(countClauseOf(`${BEFORE}:`)).toEqual({ count: LIMIT, list: '' })
    expect(countClauseOf(`${BEFORE}: [screen:user.profile]`)).toEqual({
      count: LIMIT,
      list: ' [screen:user.profile]',
    })
    expect(countClauseOf(`${BEFORE}:A and C onward`)).toEqual({
      count: LIMIT,
      list: 'A and C onward',
    })
  })
  it('reads the last count clause of a text, whatever follows the colon of an earlier one', () => {
    expect(
      countClauseOf(
        'On devices C onward in turn, sign in, until [invariant:device-limit.limit] devices are shown: [screen:device], then sign in again, until the account is signed in on [invariant:device-limit.limit] devices: A and C onward',
      ),
    ).toEqual({ count: LIMIT, list: ' A and C onward' })
  })
  it('reads no count past a colon that ends the clause before it', () => {
    expect(
      countClauseOf(
        'On devices C onward in turn, sign in, until the list reads: [invariant:device-limit.limit] devices',
      ),
    ).toBeUndefined()
  })
})
