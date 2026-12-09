import type { ResultAsync } from 'neverthrow'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import type { DataError, LocalDb } from '@workspace/data'
import { openTestDb, readSchema } from '@workspace/data/testing'
import { boundIdOf, boundRandomOf } from '@workspace/ids'
import { CONTRACT_ROLES, type TenantRole } from '@workspace/kernel'

import memoTable from '../../__fixtures__/memo.surql'
import memoViewStatement from '../../__fixtures__/memo-view.surql'
import { memoCommands, memoSchema } from '../../__fixtures__/row-memo'
import type { Membership } from '../../protocol'
import { FakeLocks, type GatewayStub, gatewayStub, manualClock } from '../../testing'
import { LocalRowStore } from '../adapters/local-row-store'
import { bytesOf } from '../driver-bytes'
import { RowWritePath, tabPeers } from '../row-write-path'

import { createRowSync, type RowSyncRefusal } from './index'

const key = 'acme'
const region = `tenant:${key}`
const FRAME = 1500

let server: LocalDb
let stub: GatewayStub
const opened: LocalDb[] = []

const membership = (identity: string, role: TenantRole): Membership => ({
  tenant: { id: 'tnt_acme', key, name: 'Acme' },
  role,
  generation: { at: '2026-12-09T10:00:00Z', id: `mbr_${identity}` },
})

// The first digest of a process is slow to start; a command's id check takes one.
beforeAll(async () => {
  await boundRandomOf('idn_warm', 'up')
})

beforeEach(async () => {
  server = (
    await openTestDb({ database: 'tenant', schema: `${readSchema('tenant')}\n${memoTable}` })
  )._unsafeUnwrap()
  stub = gatewayStub({
    local: server,
    schema: memoSchema,
    clock: manualClock(),
    rowFrameBytes: FRAME,
  })

  for (const [identity, role] of [
    ['idn_ann', CONTRACT_ROLES.member],
    ['idn_bob', CONTRACT_ROLES.member],
    ['idn_ada', CONTRACT_ROLES.admin],
  ] as const) {
    stub.setMemberships(identity, { memberships: [membership(identity, role)], revision: 1 })
  }
})

afterEach(async () => {
  await stub.close()

  for (const db of opened.splice(0)) {
    await db.close()
  }

  await server.close()
})

/** Waits for `pending` and answers its value; a failure fails the spec. */
const done = async <T>(pending: ResultAsync<T, DataError>): Promise<T> =>
  (await pending)._unsafeUnwrap()

const settle = () => new Promise((resolve) => setTimeout(resolve, 80))

/** A device of `identity`, its row sync started over its own database. */
async function device(identity: string, name = 'device') {
  const local = (
    await openTestDb({ database: 'tenant', schema: `${readSchema('tenant')}\n${memoTable}` })
  )._unsafeUnwrap()
  const store = new LocalRowStore({
    local,
    schema: memoSchema,
    locks: new FakeLocks(),
    lockName: 'rows',
  })
  const transport = stub.transport(identity, name)
  const refusals: RowSyncRefusal[] = []
  const sync = createRowSync({
    region,
    generation: membership(identity, CONTRACT_ROLES.member).generation,
    local: store,
    transport,
    onRefused: (refusal) => refusals.push(refusal),
    onChanged: () => {},
    frameBytes: FRAME,
  })

  opened.push(local)
  transport.start()
  sync.start()
  await settle()

  const tab = () => new RowWritePath({ store, schema: memoSchema, peers: tabPeers() })
  const view = async (id: string) =>
    (await local.db.query<[Record<string, unknown> | undefined]>(memoViewStatement, { id }))[0]

  return { identity, local, store, transport, sync, refusals, path: tab(), tab, view }
}

type Device = Awaited<ReturnType<typeof device>>

/** 1990 characters that do not compress. */
const noise = () =>
  Array.from(
    { length: 1990 },
    () => 'abcdefghijklmnopqrstuvwxyz'[Math.floor(Math.random() * 26)],
  ).join('')

/** A memo id `owner` may create, bound to it by the seed `seed-<name>`. */
const idOf = (owner: string, name: string) => boundIdOf('mmo', owner, `seed-${name}`, '01hzzzzzzz')

/** `owner` creates the memo named `name` with `body`, and its row sync sends it; answers its id. */
async function creates(owner: Device, name: string, body = `body of ${name}`): Promise<string> {
  const id = await idOf(owner.identity, name)

  await done(
    owner.path.run(
      memoCommands.create,
      { id, author: owner.identity, body },
      { seed: `seed-${name}` },
    ),
  )
  owner.sync.drain()
  await settle()

  return id
}

describe('createRowSync, against the stub', () => {
  it('sends a create, an update and a delete: each acked, and another reader gaining, changing and losing the row', async () => {
    const ann = await device('idn_ann')
    const bob = await device('idn_bob')
    const id = await idOf('idn_ann', 'one')

    await done(
      ann.path.run(
        memoCommands.create,
        { id, author: 'idn_ann', body: 'hello' },
        { seed: 'seed-one' },
      ),
    )
    ann.sync.drain()
    await settle()
    expect(await bob.view(id)).toMatchObject({ body: 'hello', row_version: 1 })

    await done(ann.path.run(memoCommands.setTag, { id, tag: 'final' }))
    ann.sync.drain()
    await settle()
    expect(await bob.view(id)).toMatchObject({ tag: 'final', row_version: 2 })

    await done(ann.path.run(memoCommands.remove, { id }))
    ann.sync.drain()
    await settle()
    expect(await bob.view(id)).toBeUndefined()
    expect(await done(ann.sync.unsent())).toBe(0)
    expect(ann.refusals).toEqual([])
  })

  it('replays a create, an update and a delete queued offline to a tombstone, and no other device holds the row', async () => {
    const ann = await device('idn_ann')
    const bob = await device('idn_bob')
    const id = await idOf('idn_ann', 'offline')

    ann.transport.goOffline()
    await done(
      ann.path.run(
        memoCommands.create,
        { id, author: 'idn_ann', body: 'hi' },
        { seed: 'seed-offline' },
      ),
    )
    await done(ann.path.run(memoCommands.setTag, { id, tag: 'x' }))
    await done(ann.path.run(memoCommands.remove, { id }))
    ann.transport.goOnline()
    await settle()
    await settle()

    expect(await done(ann.sync.unsent())).toBe(0)
    expect(await ann.view(id)).toBeUndefined()
    expect(await bob.view(id)).toBeUndefined()
    expect(ann.refusals).toEqual([])
  })

  it('closes a command whose ack was lost, across a later write, a delete and a restart of the hub, with no second change', async () => {
    const ann = await device('idn_ann')
    const bob = await device('idn_bob')
    const id = await creates(ann, 'lost')

    stub.dropNextRowAck()
    await done(ann.path.run(memoCommands.setTag, { id, tag: 'one' }))
    ann.sync.drain()
    await settle()
    await done(ann.path.run(memoCommands.setTag, { id, tag: 'two' }))
    ann.sync.drain()
    await settle()

    expect(await done(ann.sync.unsent())).toBe(2)

    stub.restartRowHub()
    await settle()
    await settle()

    expect(await done(ann.sync.unsent())).toBe(0)
    expect(await bob.view(id)).toMatchObject({ tag: 'two', row_version: 3 })

    stub.dropNextRowAck()
    await done(ann.path.run(memoCommands.remove, { id }))
    ann.sync.drain()
    await settle()
    stub.restartRowHub()
    await settle()
    await settle()

    expect(await done(ann.sync.unsent())).toBe(0)
    expect(ann.refusals).toEqual([])
    expect(await bob.view(id)).toBeUndefined()
  })

  it('drops an edit queued offline on a row another device deleted, before replay, and tells it', async () => {
    const ann = await device('idn_ann')
    const other = await device('idn_ann', 'other')
    const id = await creates(ann, 'deleted')

    ann.transport.goOffline()
    await done(ann.path.run(memoCommands.setTag, { id, tag: 'late' }))
    await done(other.path.run(memoCommands.remove, { id }))
    other.sync.drain()
    await settle()
    ann.transport.goOnline()
    await settle()
    await settle()

    expect(await ann.view(id)).toBeUndefined()
    expect(await done(ann.sync.unsent())).toBe(0)
    expect(ann.refusals.map(({ reason }) => reason)).toEqual(['dropped'])
  })

  it("drops an admin's queued edit of another's row on its demotion, tells it, and holds the row plain", async () => {
    const ann = await device('idn_ann')
    const ada = await device('idn_ada')
    const id = await creates(ann, 'demoted')

    expect((await ada.view(id))?.['row_stamps']).toBeDefined()

    await done(ada.path.run(memoCommands.setTag, { id, tag: 'admin was here' }))
    await stub.changeRole('idn_ada', key, CONTRACT_ROLES.member)
    await settle()
    await settle()

    expect(ada.refusals.map(({ reason }) => reason)).toEqual(['dropped'])
    expect(await done(ada.sync.unsent())).toBe(0)
    expect((await ada.view(id))?.['row_stamps']).toBeUndefined()
    expect((await ada.view(id))?.['body_doc']).toBeUndefined()
  })

  it('takes a form change across a reconnect each way', async () => {
    const ann = await device('idn_ann')
    const ada = await device('idn_ada')
    const id = await creates(ann, 'forms')

    ada.transport.goOffline()
    await stub.changeRole('idn_ada', key, CONTRACT_ROLES.member)
    ada.transport.goOnline()
    await settle()
    expect((await ada.view(id))?.['body_doc']).toBeUndefined()

    ada.transport.goOffline()
    await stub.changeRole('idn_ada', key, CONTRACT_ROLES.admin)
    ada.transport.goOnline()
    await settle()
    expect((await ada.view(id))?.['body_doc']).toBeDefined()
    expect((await ada.view(id))?.['row_stamps']).toBeDefined()
  })

  it('lets the later of two tabs’ writes win on every device', async () => {
    const ann = await device('idn_ann')
    const bob = await device('idn_bob')
    const id = await creates(ann, 'tabs')

    await Promise.all([
      done(ann.path.run(memoCommands.setTag, { id, tag: 'first' })),
      done(ann.tab().run(memoCommands.setTag, { id, tag: 'second' })),
    ])
    ann.sync.drain()
    await settle()
    await settle()

    expect(await ann.view(id)).toMatchObject({ tag: 'second' })
    expect(await bob.view(id)).toMatchObject({ tag: 'second' })
  })

  it('carries a document four times the frame size in parts, both ways', async () => {
    const ann = await device('idn_ann')
    const other = await device('idn_ann', 'other')
    const id = await creates(ann, 'large', noise())
    const last = noise()

    // Each rewrite keeps the text's history in its document, which grows past four frames.
    for (const body of [noise(), last]) {
      await done(ann.path.run(memoCommands.updateBody, { id, body }))
      ann.sync.drain()
      await settle()
    }

    const held = await other.view(id)

    expect(held).toMatchObject({ body: last, row_version: 3 })
    expect(bytesOf(held?.['body_doc'])?.length).toBeGreaterThan(4 * FRAME)
    expect(stub.rowParts()).toBeGreaterThanOrEqual(8)
    expect(await done(ann.sync.unsent())).toBe(0)
  })
})
