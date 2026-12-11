import { describe, expect, it } from 'vitest'

import { nextStamp, type Stamp, stampOrder, stamp as stampSchema } from './stamps'

const stamp = (counter: number, peer: string): Stamp => ({ counter, peer })

describe('stampOrder', () => {
  it('orders two stamps by their counter first', () => {
    expect(stampOrder(stamp(2, '1'), stamp(1, '9'))).toBe(1)
    expect(stampOrder(stamp(1, '9'), stamp(2, '1'))).toBe(-1)
  })

  it('decides an equal counter by the peer, compared as an unsigned 64-bit number', () => {
    expect(stampOrder(stamp(3, '18446744073709551615'), stamp(3, '2'))).toBe(1)
    expect(stampOrder(stamp(3, '10'), stamp(3, '9'))).toBe(1)
    expect(stampOrder(stamp(3, '9'), stamp(3, '10'))).toBe(-1)
  })

  it('answers 0 for equal stamps: a replayed set', () => {
    expect(stampOrder(stamp(3, '7'), stamp(3, '7'))).toBe(0)
  })

  it('lets any stamp beat none: a field holding its default loses to any set', () => {
    expect(stampOrder(stamp(0, '0'), undefined)).toBe(1)
    expect(stampOrder(undefined, stamp(0, '0'))).toBe(-1)
    expect(stampOrder(undefined, undefined)).toBe(0)
  })
})

describe('nextStamp', () => {
  it('is one past the greatest counter the device knows for the field, base and pending together', () => {
    // The base's stamp is the greater one.
    expect(nextStamp([stamp(9, '1'), stamp(2, '2')], '5')).toEqual(stamp(10, '5'))
    // A pending set's stamp is the greater one.
    expect(nextStamp([stamp(4, '1'), stamp(7, '2')], '5')).toEqual(stamp(8, '5'))
  })

  it('starts at 1 for a field the device knows no stamp of', () => {
    expect(nextStamp([], '5')).toEqual(stamp(1, '5'))
  })
})

describe('the stamp schema', () => {
  it('takes a peer of 64 unsigned bits written in decimal, and nothing else', () => {
    expect(stampSchema.safeParse(stamp(1, '18446744073709551615')).success).toBe(true)
    expect(stampSchema.safeParse(stamp(1, '18446744073709551616')).success).toBe(false)
    expect(stampSchema.safeParse(stamp(1, '-1')).success).toBe(false)
    expect(stampSchema.safeParse(stamp(1, 'x1')).success).toBe(false)
    expect(stampSchema.safeParse(stamp(-1, '1')).success).toBe(false)
  })
})
