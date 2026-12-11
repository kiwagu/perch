import { describe, expect, it } from 'vitest'

import { encodedSize, encodeRowMessage, rowServerMessage } from '../../rows'

import { completed, frameUnits, wholeUnit } from './units'

const envelope = {
  region: 'tenant:acme',
  generation: { at: '2026-12-09T10:00:00Z', id: 'mbr_ann' },
  sub: 'sub-1',
}
const removals = Array.from({ length: 60 }, (_, at) => ({ table: 'memo', id: `mmo_${at}` }))
const sizes = (frames: readonly Parameters<typeof encodeRowMessage>[1][]) =>
  frames.map((frame) => encodedSize(encodeRowMessage(rowServerMessage, frame)))

describe('units', () => {
  it('keeps every frame of a unit within the frame budget, its real unit id and flags counted', () => {
    const unit = wholeUnit(envelope, [], removals, 1100)

    expect(unit.frames.length).toBeGreaterThan(1)
    expect(Math.max(...sizes(unit.frames))).toBeLessThanOrEqual(1100)
  })

  it("keeps every frame of an answer within the budget, the last one's complete flag counted", () => {
    const units = completed(envelope, frameUnits(envelope, [], removals, 1100))

    expect(Math.max(...sizes(units.flatMap((unit) => unit.frames)))).toBeLessThanOrEqual(1100)
  })
})
