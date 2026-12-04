import type { LoroDoc, LoroMap } from 'loro-crdt'
import { describe, expect, it } from 'vitest'

import type { RegionRef } from '../../region-doc'
import { SERVER_PEER } from '../server-peer'

import {
  containerOf,
  copyOf,
  MERGEABLE,
  mine,
  owner,
  recordIn,
  regionWithEntry,
  schema,
} from './__fixtures__/records'
import { planRecordUpsert, type RecordUpsert } from './upsert'

function upsert(doc: LoroDoc, write: RecordUpsert, region: RegionRef = mine) {
  return planRecordUpsert({ doc, region, schema, write })
}

/** Applies a planned upsert to the document, as the hub imports what the log accepted. */
function applied(doc: LoroDoc, write: RecordUpsert): ReturnType<typeof upsert> {
  const planned = upsert(doc, write)
  const bytes = planned.isOk() ? planned.value.plan?.bytes : undefined

  if (bytes) {
    doc.import(bytes)
  }

  return planned
}

const later: RecordUpsert = {
  table: 'entry',
  id: 'ent_1',
  set: { kind: 'removed', event_at: new Date('2026-12-04T10:00:00.000Z'), event_order: 2 },
  unset: ['read_at'],
  newer: 'event_order',
}

const fresh = (table: string, id: string, order = 1): RecordUpsert => ({
  table,
  id,
  set: {
    identity: 'idn_a',
    kind: 'role-changed',
    event_at: new Date('2026-12-04T09:00:00.000Z'),
    event_order: order,
  },
  newer: 'event_order',
})

describe("the server's upsert of a record, newer by a field", () => {
  it("creates a missing record of a table only the server writes in a container of the server's own", () => {
    const doc = regionWithEntry()
    const before = doc.version()
    const { outcome, plan } = upsert(doc, fresh('entry', 'ent_2'))._unsafeUnwrap()

    expect(outcome).toBe('created')
    expect(doc.version().compare(before)).toBe(0)
    expect(plan?.deletes).toEqual([])
    expect(plan?.upserts).toMatchObject([
      {
        table: 'entry',
        key: 'ent_2',
        entry: 'entry/ent_2',
        data: { kind: 'role-changed', event_order: 1 },
      },
    ])

    const device = copyOf(doc)

    device.import(plan?.bytes ?? new Uint8Array())

    expect(recordIn(device, 'entry/ent_2')).toEqual({
      identity: owner,
      kind: 'role-changed',
      event_at: '2026-12-04T09:00:00.000Z',
      event_order: 1,
    })
    expect(containerOf(device, 'entry/ent_2')).toMatch(`@${SERVER_PEER}:Map`)
    expect(device.version().encode()).toEqual(plan?.version)
  })

  it('creates a missing record of another table in the map every device derives, dropping what a deleted one left', () => {
    const doc = regionWithEntry()
    const left = doc.getMap('records').ensureMergeableMap('item/itm_1')

    left.set('kind', 'old')
    left.ensureMergeableText('note').update('left behind')
    doc.commit()
    doc.getMap('records').delete('item/itm_1')
    doc.commit()

    const { outcome, plan } = upsert(doc, fresh('item', 'itm_1'))._unsafeUnwrap()
    const device = copyOf(doc)

    device.import(plan?.bytes ?? new Uint8Array())

    expect(outcome).toBe('created')
    expect(containerOf(device, 'item/itm_1')?.startsWith(MERGEABLE)).toBe(true)
    expect(recordIn(device, 'item/itm_1')).toEqual({
      identity: owner,
      kind: 'role-changed',
      event_at: '2026-12-04T09:00:00.000Z',
      event_order: 1,
    })
  })

  it('applies a newer write in the record it holds: sets and removes fields, never replaces the map', () => {
    const doc = regionWithEntry()
    const container = containerOf(doc, 'entry/ent_1')
    const { outcome, plan } = applied(doc, later)._unsafeUnwrap()

    expect(outcome).toBe('applied')
    expect(containerOf(doc, 'entry/ent_1')).toBe(container)
    expect(recordIn(doc, 'entry/ent_1')).toEqual({
      identity: owner,
      kind: 'removed',
      event_at: '2026-12-04T10:00:00.000Z',
      event_order: 2,
    })
    expect(plan?.upserts[0]?.data).not.toHaveProperty('read_at')
  })

  it('answers a write of the same order as applied, changing nothing: a replay', () => {
    const doc = regionWithEntry()

    applied(doc, later)._unsafeUnwrap()

    expect(upsert(doc, later)._unsafeUnwrap()).toEqual({ outcome: 'applied', plan: undefined })
    expect(upsert(doc, { ...later, set: { ...later.set, kind: 'other' } })._unsafeUnwrap()).toEqual(
      { outcome: 'applied', plan: undefined },
    )
  })

  it('answers an older write as superseded, changing nothing', () => {
    const doc = regionWithEntry()

    applied(doc, later)._unsafeUnwrap()

    expect(
      upsert(doc, { ...later, set: { kind: 'stale', event_order: 1 }, unset: [] })._unsafeUnwrap(),
    ).toEqual({ outcome: 'superseded', plan: undefined })
  })

  it('ends with the newer write whichever of two comes first', () => {
    const older = fresh('entry', 'ent_2', 5)
    const newer: RecordUpsert = {
      ...fresh('entry', 'ent_2', 7),
      set: { ...fresh('entry', 'ent_2', 7).set, kind: 'removed' },
    }
    const inOrder = regionWithEntry()
    const reversed = regionWithEntry()

    expect(applied(inOrder, older)._unsafeUnwrap().outcome).toBe('created')
    expect(applied(inOrder, newer)._unsafeUnwrap().outcome).toBe('applied')
    expect(applied(reversed, newer)._unsafeUnwrap().outcome).toBe('created')
    expect(applied(reversed, older)._unsafeUnwrap().outcome).toBe('superseded')
    expect(recordIn(inOrder, 'entry/ent_2')).toEqual(recordIn(reversed, 'entry/ent_2'))
    expect(recordIn(reversed, 'entry/ent_2')).toMatchObject({ kind: 'removed', event_order: 7 })
  })

  it('applies a write over a record whose field holds no number', () => {
    const doc = regionWithEntry()

    ;(doc.getMap('records').get('entry/ent_1') as LoroMap).delete('event_order')
    doc.commit()

    expect(upsert(doc, later)._unsafeUnwrap().outcome).toBe('applied')
  })

  it.each<[string, RecordUpsert, RegionRef, string]>([
    [
      'a field it orders by that it does not set',
      { ...later, set: { kind: 'removed' } },
      mine,
      'event_order is not set to a number',
    ],
    [
      'an order that is not a number',
      { ...later, set: { event_order: '2' } },
      mine,
      'event_order is not set to a number',
    ],
    [
      'an order that is not finite',
      { ...later, set: { event_order: Number.NaN } },
      mine,
      'event_order is not set to a number',
    ],
    [
      'a field the table does not have',
      { ...later, set: { ...later.set, colour: 'red' } },
      mine,
      'colour is not a field of entry',
    ],
    [
      'a field it removes that the table does not have',
      { ...later, unset: ['colour'] },
      mine,
      'colour is not a field of entry',
    ],
    [
      'a field it both sets and removes',
      { ...later, unset: ['kind'] },
      mine,
      'entry.kind is both set and removed',
    ],
    [
      'a table of another kind of region',
      fresh('note', 'nte_1'),
      mine,
      'note is not a table of private regions',
    ],
    [
      'another identity in a private region',
      { ...fresh('entry', 'ent_2'), set: { ...fresh('entry', 'ent_2').set, identity: 'idn_b' } },
      mine,
      'entry.identity names another identity than identity:idn_a',
    ],
  ])('refuses %s', (_, write, region, message) => {
    const error = upsert(regionWithEntry(), write, region)._unsafeUnwrapErr()

    expect(error.code).toBe('data:WRITE_REJECTED')
    expect(error.message).toContain(message)
  })
})
