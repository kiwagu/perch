import type { LoroDoc, LoroMap } from 'loro-crdt'
import { afterEach, describe, expect, it } from 'vitest'

import { countRows } from '../__fixtures__/log'
import type { RecordUpsert } from '../record-write'

import {
  actor,
  closeHubs,
  entryIn,
  type HubFixtureOptions,
  openHub,
  region,
  removeOwner,
  snapshotOf,
  subscriber,
  type TestSubscriber,
} from './__fixtures__/hub'

afterEach(closeHubs)

const at = (minute: number) => new Date(Date.UTC(2026, 11, 4, 9, minute))

/** The server's write of an event into the owner's entry `id`, ordered by `event_order`. */
const event = (id: string, order: number, kind = 'role-changed'): RecordUpsert => ({
  table: 'entry',
  id,
  set: { identity: actor.id, kind, event_at: at(order), event_order: order },
  unset: ['read_at'],
  newer: 'event_order',
})

/** A hub whose owner's device `a` is subscribed to the empty private region. */
async function subscribed(options: HubFixtureOptions = {}) {
  const fixture = await openHub(options)
  const a = subscriber('a')

  ;(await fixture.hub.subscribe(region, actor, a, null))._unsafeUnwrap()

  return { ...fixture, a }
}

/** The changes a device made since `from`, as its outbox would push them. */
function markRead(device: TestSubscriber, id: string): Uint8Array {
  const from = device.doc.version()

  ;(device.doc.getMap('records').get(`entry/${id}`) as LoroMap).set('read_at', at(30).toISOString())
  device.doc.commit()

  return device.doc.export({ mode: 'update', from })
}

/** The records a document holds. */
const recordsIn = (doc: LoroDoc) => doc.getMap('records').toJSON() as Record<string, unknown>

describe("the server's upsert, unset and delete of a region's records", () => {
  it('reach a subscribed device as they happen, and a device that was away from its version', async () => {
    const { hub, local, a } = await subscribed()
    const away = subscriber('away')

    away.doc.import(snapshotOf(a.doc))
    const known = away.doc.version().encode()

    expect((await hub.upsertRecord(region, event('ent_1', 1)))._unsafeUnwrap()).toEqual({
      outcome: 'created',
      head: 1,
    })
    expect(entryIn(a.doc, 'ent_1')).toMatchObject({ kind: 'role-changed', event_order: 1 })

    ;(await hub.push(region.id, a, 1, [markRead(a, 'ent_1')]))._unsafeUnwrap()
    expect(a.received.at(-1)).toMatchObject({ type: 'ack', head: 2 })

    expect((await hub.upsertRecord(region, event('ent_1', 3, 'removed')))._unsafeUnwrap()).toEqual({
      outcome: 'applied',
      head: 3,
    })
    expect(entryIn(a.doc, 'ent_1')).toEqual({
      identity: `identity:${actor.id}`,
      kind: 'removed',
      event_at: at(3).toISOString(),
      event_order: 3,
    })
    expect((await hub.upsertRecord(region, event('ent_1', 2, 'stale')))._unsafeUnwrap()).toEqual({
      outcome: 'superseded',
      head: 3,
    })

    ;(await hub.upsertRecord(region, event('ent_2', 4)))._unsafeUnwrap()
    expect(
      (
        await hub.writeRecord(region, { table: 'entry', id: 'ent_2', set: {}, unset: ['kind'] })
      )._unsafeUnwrap(),
    ).toBe(5)
    expect(entryIn(a.doc, 'ent_2')).not.toHaveProperty('kind')
    expect((await hub.deleteRecord(region, { table: 'entry', id: 'ent_1' }))._unsafeUnwrap()).toBe(
      6,
    )
    expect(entryIn(a.doc, 'ent_1')).toBeUndefined()
    expect((await hub.deleteRecord(region, { table: 'entry', id: 'ent_1' }))._unsafeUnwrap()).toBe(
      6,
    )

    expect(await countRows(local, 'entry')).toBe(1)
    expect(await countRows(local, '_replica_update')).toBe(6)

    ;(await hub.subscribe(region, actor, away, known))._unsafeUnwrap()
    expect(away.received).toEqual([expect.objectContaining({ type: 'updates', snapshot: false })])
    expect(recordsIn(away.doc)).toEqual(recordsIn(a.doc))
  })

  it('end with the newer of two events whichever the hub takes first', async () => {
    const { hub, a } = await subscribed()

    expect((await hub.upsertRecord(region, event('ent_1', 5)))._unsafeUnwrap().outcome).toBe(
      'created',
    )
    expect(
      (await hub.upsertRecord(region, event('ent_1', 7, 'removed')))._unsafeUnwrap().outcome,
    ).toBe('applied')
    expect(
      (await hub.upsertRecord(region, event('ent_2', 7, 'removed')))._unsafeUnwrap().outcome,
    ).toBe('created')
    expect((await hub.upsertRecord(region, event('ent_2', 5)))._unsafeUnwrap().outcome).toBe(
      'superseded',
    )

    const { identity, kind, event_order } = entryIn(a.doc, 'ent_1') ?? {}

    expect({ identity, kind, event_order }).toEqual({
      identity: `identity:${actor.id}`,
      kind: 'removed',
      event_order: 7,
    })
    expect(entryIn(a.doc, 'ent_2')).toMatchObject({ kind: 'removed', event_order: 7 })
  })

  it("lets a device's stale read mark meet a newer event: both sides agree, and the event stays unread", async () => {
    const { hub, a } = await subscribed()

    ;(await hub.upsertRecord(region, event('ent_1', 1)))._unsafeUnwrap()

    const stale = markRead(a, 'ent_1')

    ;(await hub.upsertRecord(region, event('ent_1', 2, 'removed')))._unsafeUnwrap()
    ;(await hub.push(region.id, a, 1, [stale]))._unsafeUnwrap()

    const server = subscriber('server')

    ;(await hub.subscribe(region, actor, server, null))._unsafeUnwrap()

    expect(a.received.at(-1)).toMatchObject({ type: 'ack' })
    expect(entryIn(server.doc, 'ent_1')).toEqual(entryIn(a.doc, 'ent_1'))
    expect(entryIn(a.doc, 'ent_1')).toMatchObject({ kind: 'removed', event_order: 2 })
    expect(entryIn(a.doc, 'ent_1')).not.toHaveProperty('read_at')
  })

  it("lets a device's stale read mark meet a delete: the record stays deleted on both sides", async () => {
    const { hub, local, a } = await subscribed()

    ;(await hub.upsertRecord(region, event('ent_1', 1)))._unsafeUnwrap()

    const stale = markRead(a, 'ent_1')

    ;(await hub.deleteRecord(region, { table: 'entry', id: 'ent_1' }))._unsafeUnwrap()
    ;(await hub.push(region.id, a, 1, [stale]))._unsafeUnwrap()

    const server = subscriber('server')

    ;(await hub.subscribe(region, actor, server, null))._unsafeUnwrap()

    expect(a.received.at(-1)).toMatchObject({ type: 'ack' })
    expect(entryIn(a.doc, 'ent_1')).toBeUndefined()
    expect(entryIn(server.doc, 'ent_1')).toBeUndefined()
    expect(await countRows(local, 'entry')).toBe(0)
  })

  it('refuses a write of the server into a private region whose identity is gone, logging nothing', async () => {
    const { hub, local, a } = await subscribed()

    ;(await hub.upsertRecord(region, event('ent_1', 1)))._unsafeUnwrap()
    await removeOwner(local)

    const writes = [
      hub.upsertRecord(region, event('ent_2', 2)),
      hub.upsertRecord(region, event('ent_1', 3)),
      hub.writeRecord(region, { table: 'entry', id: 'ent_1', set: { kind: 'removed' } }),
      hub.deleteRecord(region, { table: 'entry', id: 'ent_1' }),
    ]

    for (const written of writes) {
      const error = (await written)._unsafeUnwrapErr()

      expect(error.code).toBe('data:WRITE_REJECTED')
      expect(error.message).toMatch(/^identity: /)
    }

    expect(await countRows(local, '_replica_update')).toBe(1)
    expect(a.received.filter((message) => message.type === 'updates')).toHaveLength(2)
    expect(entryIn(a.doc, 'ent_1')).toMatchObject({ event_order: 1 })
  })

  it('refuses an upsert the schema refuses, changing nothing', async () => {
    const { hub, local } = await subscribed()

    expect(
      (
        await hub.upsertRecord(region, { ...event('ent_1', 1), set: { kind: 'no order' } })
      )._unsafeUnwrapErr().code,
    ).toBe('data:WRITE_REJECTED')
    expect(await countRows(local, '_replica_update')).toBe(0)
  })

  it('fails every write once the hub is closed', async () => {
    const { hub } = await openHub()

    await hub.close()

    for (const written of [
      hub.upsertRecord(region, event('ent_1', 1)),
      hub.deleteRecord(region, { table: 'entry', id: 'ent_1' }),
    ]) {
      expect((await written)._unsafeUnwrapErr().code).toBe('data:WRITE_FAILED')
    }
  })
})

describe("the server's compaction of a region", () => {
  it('replaces the rows up to the head with its own snapshot on request, with no device connected', async () => {
    const { hub, local } = await openHub()

    for (let order = 1; order <= 130; order += 1) {
      ;(await hub.upsertRecord(region, event(`ent_${order}`, order)))._unsafeUnwrap()

      if (order > 10) {
        ;(
          await hub.deleteRecord(region, { table: 'entry', id: `ent_${order - 10}` })
        )._unsafeUnwrap()
      }
    }

    // Past the push ack's limit, the hub still compacts nothing on its own.
    expect(await countRows(local, '_replica_update')).toBe(250)
    expect(await countRows(local, '_replica_snapshot')).toBe(0)

    expect((await hub.compactRegion(region))._unsafeUnwrap()).toBe(250)
    expect(await countRows(local, '_replica_update')).toBe(0)
    expect(await countRows(local, '_replica_snapshot')).toBe(1)
    expect((await hub.compactRegion(region))._unsafeUnwrap()).toBe(250)
    expect(await countRows(local, '_replica_snapshot')).toBe(1)

    ;(await hub.retire(region.id))._unsafeUnwrap()

    const fresh = subscriber('fresh')

    ;(await hub.subscribe(region, actor, fresh, null))._unsafeUnwrap()

    expect(fresh.received).toEqual([
      expect.objectContaining({ type: 'updates', head: 250, snapshot: true }),
    ])
    expect(Object.keys(recordsIn(fresh.doc)).sort()).toEqual(
      Array.from({ length: 10 }, (_, index) => `entry/ent_${121 + index}`).sort(),
    )
    expect((await hub.upsertRecord(region, event('ent_200', 200)))._unsafeUnwrap()).toEqual({
      outcome: 'created',
      head: 251,
    })
  })

  it("answers a device's later proposal at or below the compacted row as stale", async () => {
    const { hub, local, a } = await subscribed()

    for (let order = 1; order <= 3; order += 1) {
      ;(await hub.upsertRecord(region, event(`ent_${order}`, order)))._unsafeUnwrap()
    }

    expect((await hub.compactRegion(region))._unsafeUnwrap()).toBe(3)
    ;(await hub.compact(region.id, a, 3, snapshotOf(a.doc)))._unsafeUnwrap()

    expect(a.received.at(-1)).toEqual({
      type: 'compaction',
      region: region.id,
      covers: 3,
      outcome: 'stale',
    })
    expect(await countRows(local, '_replica_snapshot')).toBe(1)
  })

  it('changes nothing in a region with no row past its snapshot', async () => {
    const { hub, local } = await openHub()

    expect((await hub.compactRegion(region))._unsafeUnwrap()).toBe(0)
    expect(await countRows(local, '_replica_snapshot')).toBe(0)
  })

  it('fails once the hub is closed', async () => {
    const { hub } = await openHub()

    await hub.close()

    expect((await hub.compactRegion(region))._unsafeUnwrapErr().code).toBe('data:WRITE_FAILED')
  })
})
