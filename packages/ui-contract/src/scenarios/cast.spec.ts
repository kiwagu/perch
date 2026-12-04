import { describe, expect, it } from 'vitest'

import { countClauseOf, devicesOpenedBy, namedAloneIn, stopCountOf } from './cast'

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
    expect(countClauseOf(`${BEFORE}:A and C onward`)).toEqual({
      count: LIMIT,
      list: 'A and C onward',
    })
  })
  it('reads no count past a colon that ends the clause before it', () => {
    expect(
      countClauseOf(
        'On devices C onward in turn, sign in, until the list reads: [invariant:device-limit.limit] devices',
      ),
    ).toBeUndefined()
  })
})

describe('namedAloneIn', () => {
  it('names the letters of a group a text names alone', () => {
    expect(namedAloneIn('On device E, open it; device C and device A wait', 'C')).toEqual([
      'E',
      'C',
    ])
    expect(namedAloneIn('On devices D onward, close it', 'C')).toEqual(['D'])
    expect(namedAloneIn('On devices C onward, close it', 'C')).toEqual([])
  })
  it('reads a range of letters whole: the part of it inside the group is named alone', () => {
    expect(namedAloneIn('Take devices C to K offline', 'D')).toEqual(['D to K'])
    expect(namedAloneIn('Take devices D to F offline', 'D')).toEqual(['D to F'])
    expect(namedAloneIn('Take browsers B to D offline', 'D')).toEqual(['D'])
    expect(namedAloneIn('Take devices A to C offline', 'D')).toEqual([])
  })
  it('reads a range written high to low whole, and a range inside a list', () => {
    expect(namedAloneIn('Take devices K to C offline in reverse order', 'D')).toEqual(['D to K'])
    expect(namedAloneIn('Take devices C to A offline', 'D')).toEqual([])
    expect(namedAloneIn('Take devices A and C to K offline', 'D')).toEqual(['D to K'])
    expect(namedAloneIn('Take devices A to B, E and F offline', 'D')).toEqual(['E', 'F'])
    expect(namedAloneIn('Take devices A to C and D onward offline', 'D')).toEqual([])
  })
  it('keeps a range a range when its ends are one letter, and reads every join of a list', () => {
    expect(namedAloneIn('Take devices D to D onward offline', 'D')).toEqual(['D'])
    expect(namedAloneIn('Take devices A, B, and E offline', 'D')).toEqual(['E'])
    expect(namedAloneIn('Take devices A, B, or E offline', 'D')).toEqual(['E'])
    expect(namedAloneIn('Take device B or E offline', 'D')).toEqual(['E'])
    expect(namedAloneIn('Take devices A and device E offline', 'D')).toEqual(['E'])
    expect(namedAloneIn('Take browser A and browser F offline', 'D')).toEqual(['F'])
    expect(namedAloneIn('Take devices C through K offline', 'D')).toEqual(['D to K'])
    expect(namedAloneIn('On devices A and every other device, wait', 'D')).toEqual([])
    expect(namedAloneIn('On devices E and every other device, wait', 'D')).toEqual(['E'])
    expect(namedAloneIn('On device D onward, wait', 'D')).toEqual(['D'])
  })
  it('reads a list of letters whole: each of its letters inside the group is named alone', () => {
    expect(namedAloneIn('Take devices B and E offline', 'D')).toEqual(['E'])
    expect(namedAloneIn('Take devices A, D and F offline', 'D')).toEqual(['D', 'F'])
    expect(namedAloneIn('On devices A and D onward, wait', 'D')).toEqual([])
    expect(namedAloneIn('On devices A and E onward, wait', 'D')).toEqual(['E'])
    expect(namedAloneIn('On devices B and C, wait', 'D')).toEqual([])
  })
})

describe('devicesOpenedBy', () => {
  const CAST = ['A', 'B', 'C', 'D']

  it('reads the devices a text opens with, alone or together', () => {
    expect(devicesOpenedBy('On device A, sign up', CAST)).toEqual(['A'])
    expect(devicesOpenedBy('Device B: wait', CAST)).toEqual(['B'])
    expect(devicesOpenedBy('Devices B and C: wait', CAST)).toEqual(['B', 'C'])
    expect(devicesOpenedBy('On browsers B and C, click it', CAST)).toEqual(['B', 'C'])
    expect(devicesOpenedBy('On devices A, B, and C, click it', CAST)).toEqual(['A', 'B', 'C'])
    expect(devicesOpenedBy('On device A and device C, click it', CAST)).toEqual(['A', 'C'])
    expect(devicesOpenedBy('On devices A to C, wait', CAST)).toEqual(['A', 'B', 'C'])
    expect(devicesOpenedBy('On devices C onward in turn, sign in', CAST)).toEqual(['C', 'D'])
    expect(devicesOpenedBy('On devices A and C onward, wait', CAST)).toEqual(['A', 'C', 'D'])
    expect(devicesOpenedBy('On devices B to C onward, wait', CAST)).toEqual(['B', 'C'])
  })
  it('reads no opening that is not a whole subject', () => {
    expect(devicesOpenedBy('On devices A and every other device, click it', CAST)).toBeUndefined()
    expect(devicesOpenedBy('On device A or another, click it', CAST)).toBeUndefined()
    expect(devicesOpenedBy('Device B is signed out: it shows the page', CAST)).toBeUndefined()
    expect(devicesOpenedBy('Click [sample.save-button] on device A', CAST)).toBeUndefined()
  })
})
