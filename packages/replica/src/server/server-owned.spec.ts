import { LoroDoc, LoroMap } from 'loro-crdt'
import { describe, expect, it } from 'vitest'

import { OWNER_ABILITY } from '@workspace/kernel'

import type { ReplicaSchema } from '../schema'

import { exportSince, forkOf } from './__fixtures__/batch'
import { type ValidateBatchInput, validateBatch } from './batch-validator'
import { SERVER_PEER } from './server-peer'

const owner = 'identity:idn_a'

/** A private region with a table only the server writes, which leaves `read_at` to devices, and one it does not mark. */
const schema: ReplicaSchema = {
  entry: {
    region: 'private',
    fields: {
      identity: { kind: 'record', table: 'identity' },
      kind: { kind: 'plain' },
      event_at: { kind: 'datetime' },
      read_at: { kind: 'datetime' },
      seen_at: { kind: 'datetime' },
    },
    serverOwned: { deviceFields: ['read_at'] },
  },
  profile: {
    region: 'private',
    fields: { identity: { kind: 'record', table: 'identity' }, name: { kind: 'plain' } },
  },
}

/** The server's document of the owner's private region, holding the entry `ent_1` the server wrote. */
function regionWithEntry(): LoroDoc {
  const doc = new LoroDoc()

  doc.setPeerId(SERVER_PEER)

  const entry = doc.getMap('records').setContainer('entry/ent_1', new LoroMap())

  entry.set('identity', owner)
  entry.set('kind', 'role-changed')
  entry.set('event_at', '2026-12-04T09:00:00.000Z')
  doc.commit()

  return doc
}

/** The device's records map, in its own copy of the region. */
const recordsOf = (device: LoroDoc): LoroMap => device.getMap('records')

/** The entry as the device holds it. */
const entryOf = (device: LoroDoc): LoroMap => recordsOf(device).get('entry/ent_1') as LoroMap

function judge(server: LoroDoc, device: LoroDoc) {
  const batch: ValidateBatchInput = {
    doc: server,
    region: { kind: 'private', id: owner },
    actor: 'idn_a',
    ability: OWNER_ABILITY,
    schema,
    updates: [exportSince(device, server)],
  }

  return validateBatch(batch)
}

describe('a device batch in a table only the server writes', () => {
  it('refuses a record the device creates', () => {
    const server = regionWithEntry()
    const device = forkOf(server)
    const created = recordsOf(device).ensureMergeableMap('entry/ent_2')

    created.set('identity', owner)
    created.set('kind', 'role-changed')

    expect(judge(server, device)._unsafeUnwrapErr()).toEqual({
      reason: 'forbidden-action',
      detail: 'entry/ent_2:create',
    })
  })

  it('refuses a record the device deletes', () => {
    const server = regionWithEntry()
    const device = forkOf(server)

    recordsOf(device).delete('entry/ent_1')

    expect(judge(server, device)._unsafeUnwrapErr()).toEqual({
      reason: 'forbidden-action',
      detail: 'entry/ent_1:delete',
    })
  })

  it('refuses a map the device puts in place of the record, whatever it holds', () => {
    const server = regionWithEntry()
    const device = forkOf(server)
    const replaced = recordsOf(device).setContainer('entry/ent_1', new LoroMap())

    replaced.set('identity', owner)
    replaced.set('kind', 'role-changed')
    replaced.set('event_at', '2026-12-04T09:00:00.000Z')

    expect(judge(server, device)._unsafeUnwrapErr()).toEqual({
      reason: 'forbidden-action',
      detail: 'entry/ent_1:replace',
    })
  })

  it('refuses a field the table does not leave to devices, set, changed or removed', () => {
    const edits: Array<[string, (entry: LoroMap) => void]> = [
      ['kind', (entry) => entry.set('kind', 'removed')],
      ['event_at', (entry) => entry.delete('event_at')],
      ['seen_at', (entry) => entry.set('seen_at', '2026-12-04T10:00:00.000Z')],
    ]

    for (const [field, edit] of edits) {
      const server = regionWithEntry()
      const device = forkOf(server)

      edit(entryOf(device))

      expect(judge(server, device)._unsafeUnwrapErr()).toEqual({
        reason: 'readonly-field',
        detail: `entry/ent_1.${field}`,
      })
    }
  })

  it('refuses a read mark that comes with a change of another field', () => {
    const server = regionWithEntry()
    const device = forkOf(server)

    entryOf(device).set('read_at', '2026-12-04T10:00:00.000Z')
    entryOf(device).set('kind', 'removed')

    expect(judge(server, device)._unsafeUnwrapErr().reason).toBe('readonly-field')
  })

  it('accepts the fields it leaves to devices, set and removed', () => {
    const server = regionWithEntry()
    const device = forkOf(server)

    entryOf(device).set('read_at', '2026-12-04T10:00:00.000Z')

    const marked = judge(server, device)._unsafeUnwrap()

    expect(marked.plan.upserts).toMatchObject([{ entry: 'entry/ent_1', key: 'ent_1' }])
    expect(marked.plan.upserts[0]?.data['read_at']).toEqual(new Date('2026-12-04T10:00:00.000Z'))

    server.import(marked.plan.bytes)
    entryOf(device).delete('read_at')

    expect(judge(server, device)._unsafeUnwrap().plan.upserts[0]?.data).not.toHaveProperty(
      'read_at',
    )
  })

  it('accepts a change and its inverse in one batch, as an undo of a refused change brings them', () => {
    const server = regionWithEntry()
    const device = forkOf(server)

    entryOf(device).set('kind', 'removed')
    device.commit()
    entryOf(device).set('kind', 'role-changed')

    expect(judge(server, device)._unsafeUnwrap().plan.upserts).toEqual([])
  })

  it('accepts a create and its delete in one batch: no record to judge', () => {
    const server = regionWithEntry()
    const device = forkOf(server)

    recordsOf(device).ensureMergeableMap('entry/ent_2').set('kind', 'role-changed')
    device.commit()
    recordsOf(device).delete('entry/ent_2')

    const plan = judge(server, device)._unsafeUnwrap().plan

    expect(plan.upserts).toEqual([])
    expect(plan.deletes).toEqual([])
  })

  it('judges a table without the annotation as before: the owner creates in it', () => {
    const server = regionWithEntry()
    const device = forkOf(server)
    const profile = recordsOf(device).ensureMergeableMap('profile/prf_1')

    profile.set('identity', owner)
    profile.set('name', 'Ann')

    expect(judge(server, device)._unsafeUnwrap().plan.upserts).toMatchObject([
      { entry: 'profile/prf_1' },
    ])
  })
})
