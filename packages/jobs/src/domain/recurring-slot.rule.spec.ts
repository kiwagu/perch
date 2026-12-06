import { describe, expect, it } from 'vitest'

import { nextSlot } from './recurring-slot.rule'

/** Daily at 03:00 UTC. */
const DAILY = { everyMs: 86_400_000, offsetMs: 10_800_000 }

describe('nextSlot', () => {
  it("gives the day's slot to a moment before it", () => {
    expect(nextSlot(DAILY, new Date('2026-12-04T02:59:59Z'))).toEqual(
      new Date('2026-12-04T03:00:00Z'),
    )
  })

  it('gives the next day to the slot itself', () => {
    expect(nextSlot(DAILY, new Date('2026-12-04T03:00:00Z'))).toEqual(
      new Date('2026-12-05T03:00:00Z'),
    )
  })

  it('gives the slot after now, whatever slots were missed', () => {
    expect(nextSlot(DAILY, new Date('2026-12-09T17:20:00Z'))).toEqual(
      new Date('2026-12-10T03:00:00Z'),
    )
  })
})
