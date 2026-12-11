import { describe, expect, it } from 'vitest'

import { cameBack, notBack, notCaughtUp } from './catch-up'
import type { Standing } from './state'

describe('the restart step catch-up', () => {
  it('waits for every device welcomed once the welcomes are measured, an ended one included', () => {
    expect([...cameBack(new Set(['a', 'c', 'd']))]).toEqual(['a', 'c', 'd'])
  })

  it('counts a device welcomed and dropped before the welcomes are measured in not caught up, not in not back', () => {
    // b was welcomed, then its socket closed before its rows completed: it waits to come back.
    const devices = new Map<string, Standing>([
      ['a', 'back'],
      ['b', 'waiting'],
      ['c', 'waiting'],
    ])
    const welcomed = new Set(['a', 'b'])

    expect(notBack(devices, welcomed)).toBe(1)
    expect(notCaughtUp(cameBack(welcomed), devices, (sim) => sim === 'a')).toBe(1)
  })

  it('counts a device welcomed and ended before the welcomes are measured in not caught up, and one ended before any welcome in none but ended', () => {
    // b was welcomed, dropped and ended on its reconnect before the measure; c ended unwelcomed.
    const devices = new Map<string, Standing>([
      ['a', 'back'],
      ['b', 'ended'],
      ['c', 'ended'],
    ])
    const welcomed = new Set(['a', 'b'])

    expect(notBack(devices, welcomed)).toBe(0)
    expect(notCaughtUp(cameBack(welcomed), devices, (sim) => sim === 'a')).toBe(1)
  })

  it('counts a device that came back and closed again before its rows completed', () => {
    const devices = new Map<string, Standing>([
      ['a', 'back'],
      ['b', 'back'],
      ['c', 'back'],
    ])
    const back = cameBack(new Set(['a', 'b', 'c']))

    // During the catch-up b's socket closes before its rows complete: it waits to come back.
    devices.set('b', 'waiting')

    expect(notCaughtUp(back, devices, (sim) => sim !== 'b')).toBe(1)
  })

  it('counts a device that came back and was ended before its rows completed', () => {
    const devices = new Map<string, Standing>([['a', 'back']])
    const back = cameBack(new Set(['a']))

    devices.set('a', 'ended')

    expect(notCaughtUp(back, devices, () => false)).toBe(1)
  })

  it('does not count a device whose rows completed on the socket it stands back on', () => {
    const devices = new Map<string, Standing>([
      ['a', 'back'],
      ['b', 'back'],
    ])
    const welcomed = new Set(['a', 'b'])

    expect(notCaughtUp(cameBack(welcomed), devices, (sim) => sim === 'a')).toBe(1)
    expect(notCaughtUp(cameBack(welcomed), devices, () => true)).toBe(0)
    expect(notBack(devices, welcomed)).toBe(0)
  })

  it('counts a device standing waiting at the end even when an earlier socket had completed its rows', () => {
    const devices = new Map<string, Standing>([['a', 'back']])
    const back = cameBack(new Set(['a']))

    devices.set('a', 'waiting')

    expect(notCaughtUp(back, devices, () => true)).toBe(1)
  })
})
