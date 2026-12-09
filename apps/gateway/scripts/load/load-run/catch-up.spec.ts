import { describe, expect, it } from 'vitest'

import { cameBack, notCaughtUp } from './catch-up'
import type { Standing } from './state'

describe('the restart step catch-up', () => {
  it('waits for the devices standing back once the welcomes are measured, and only those', () => {
    const devices = new Map<string, Standing>([
      ['a', 'back'],
      ['b', 'waiting'],
      ['c', 'ended'],
      ['d', 'back'],
    ])

    expect([...cameBack(devices)]).toEqual(['a', 'd'])
  })

  it('counts a device that came back and closed again before its rows completed', () => {
    const devices = new Map<string, Standing>([
      ['a', 'back'],
      ['b', 'back'],
      ['c', 'back'],
    ])
    const back = cameBack(devices)

    // During the catch-up b's socket closes before its rows complete: it waits to come back.
    devices.set('b', 'waiting')

    expect(notCaughtUp(back, devices, (sim) => sim !== 'b')).toBe(1)
  })

  it('counts a device that came back and was ended before its rows completed', () => {
    const devices = new Map<string, Standing>([['a', 'back']])
    const back = cameBack(devices)

    devices.set('a', 'ended')

    expect(notCaughtUp(back, devices, () => false)).toBe(1)
  })

  it('does not count a device whose rows completed on the socket it stands back on', () => {
    const devices = new Map<string, Standing>([
      ['a', 'back'],
      ['b', 'back'],
    ])

    expect(notCaughtUp(cameBack(devices), devices, (sim) => sim === 'a')).toBe(1)
    expect(notCaughtUp(cameBack(devices), devices, () => true)).toBe(0)
  })

  it('counts a device standing waiting at the end even when an earlier socket had completed its rows', () => {
    const devices = new Map<string, Standing>([['a', 'back']])
    const back = cameBack(devices)

    devices.set('a', 'waiting')

    expect(notCaughtUp(back, devices, () => true)).toBe(1)
  })
})
