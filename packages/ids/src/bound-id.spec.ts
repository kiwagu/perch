import { describe, expect, it } from 'vitest'

import { allocateBoundId, boundIdOf, boundRandomOf, isBoundId } from './bound-id'

const CROCKFORD_16 = /^[0-9a-hjkmnp-tv-z]{16}$/

describe('boundRandomOf', () => {
  it('derives the same 16 characters of the id alphabet from one creator and seed', async () => {
    const once = await boundRandomOf('idn_ann', 'seed-1')

    expect(once).toMatch(CROCKFORD_16)
    expect(await boundRandomOf('idn_ann', 'seed-1')).toBe(once)
  })

  it('derives other characters for another creator or another seed', async () => {
    const ann = await boundRandomOf('idn_ann', 'seed-1')

    expect(await boundRandomOf('idn_bob', 'seed-1')).not.toBe(ann)
    expect(await boundRandomOf('idn_ann', 'seed-2')).not.toBe(ann)
  })
})

describe('boundIdOf', () => {
  it('formats the prefix, the bound random segment and the time segment as an entity id', async () => {
    const random = await boundRandomOf('idn_ann', 'seed-1')

    expect(await boundIdOf('mmo', 'idn_ann', 'seed-1', '01hzzzzzzz')).toBe(
      `mmo_${random}.01hzzzzzzz`,
    )
  })
})

describe('allocateBoundId', () => {
  it('answers a fresh id with its seed, bound to its creator', async () => {
    const first = await allocateBoundId('mmo', 'idn_ann')
    const second = await allocateBoundId('mmo', 'idn_ann')

    expect(first.id).toMatch(/^mmo_[0-9a-hjkmnp-tv-z]{16}\.[0-9a-hjkmnp-tv-z]{10}$/)
    expect(first.seed).not.toBe(second.seed)
    expect(first.id).not.toBe(second.id)
    expect(await isBoundId(first.id, 'mmo', 'idn_ann', first.seed)).toBe(true)
  })
})

describe('isBoundId', () => {
  it('refuses an id of another creator, another seed or another prefix', async () => {
    const { id, seed } = await allocateBoundId('mmo', 'idn_ann')

    expect(await isBoundId(id, 'mmo', 'idn_bob', seed)).toBe(false)
    expect(await isBoundId(id, 'mmo', 'idn_ann', `${seed}-other`)).toBe(false)
    expect(await isBoundId(id, 'nte', 'idn_ann', seed)).toBe(false)
  })

  it('refuses an id that is not in its canonical lowercase form, or not an id at all', async () => {
    const { id, seed } = await allocateBoundId('mmo', 'idn_ann')

    expect(await isBoundId(id.toUpperCase().replace('MMO_', 'mmo_'), 'mmo', 'idn_ann', seed)).toBe(
      false,
    )
    expect(await isBoundId('mmo_short.time', 'mmo', 'idn_ann', seed)).toBe(false)
  })
})
