import type { LoroDoc } from 'loro-crdt'
import { describe, expect, it } from 'vitest'

import type { RegionRef } from '../../region-doc'

import { copyOf, mine, recordIn, regionWithEntry, schema } from './__fixtures__/records'
import { planRecordDelete, type RecordDelete } from './delete'

function remove(doc: LoroDoc, write: RecordDelete, region: RegionRef = mine) {
  return planRecordDelete({ doc, region, schema, write })
}

describe("the server's delete of a record", () => {
  it("deletes a record the region holds, as the server's peer, leaving the region's document as it was", () => {
    const doc = regionWithEntry()
    const before = doc.version()
    const plan = remove(doc, { table: 'entry', id: 'ent_1' })._unsafeUnwrap()

    expect(doc.version().compare(before)).toBe(0)
    expect(plan?.upserts).toEqual([])
    expect(plan?.deletes).toEqual([{ table: 'entry', key: 'ent_1', entry: 'entry/ent_1' }])

    const device = copyOf(doc)

    device.import(plan?.bytes ?? new Uint8Array())

    expect(recordIn(device, 'entry/ent_1')).toBeUndefined()
    expect(device.version().encode()).toEqual(plan?.version)
  })

  it('plans nothing for a record the region does not hold', () => {
    expect(
      remove(regionWithEntry(), { table: 'entry', id: 'ent_9' })._unsafeUnwrap(),
    ).toBeUndefined()
  })

  it('refuses a table of another kind of region', () => {
    const error = remove(regionWithEntry(), { table: 'note', id: 'nte_1' })._unsafeUnwrapErr()

    expect(error.code).toBe('data:WRITE_REJECTED')
    expect(error.message).toBe('note is not a table of private regions')
  })
})
