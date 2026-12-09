import { LoroDoc } from 'loro-crdt'
import { errAsync, okAsync } from 'neverthrow'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { dataError, type LocalDb } from '@workspace/data'
import { openTestDb, readSchema } from '@workspace/data/testing'
import { allocateBoundId } from '@workspace/ids'
import { CONTRACT_ROLES } from '@workspace/kernel'

import memoTable from '../../__fixtures__/memo.surql'
import { memoSchema } from '../../__fixtures__/row-memo'
import type { MembershipGeneration } from '../../protocol'
import {
  decodeRowMessage,
  PartAssembly,
  ROW_UNIT_STALL_MS,
  type RowCommand,
  type RowServerMessage,
  type RowsSubscribe,
  rowServerMessage,
} from '../../rows'
import { type ManualClock, manualClock } from '../../testing'
import { singleDatabase } from '../region-databases'

import { SurrealRowStore } from './adapters/surreal-row-store'
import type { RowAuthority, TenantMember } from './row-authority.port'
import { RowHub, type RowSubscriber } from './row-hub'
import type { RowStore } from './row-store.port'

const region = 'tenant:acme'
const generation = (id: string): MembershipGeneration => ({ at: '2026-12-09T10:00:00Z', id })
const ann: TenantMember = {
  identity: 'idn_ann',
  role: CONTRACT_ROLES.member,
  generation: generation('mbr_ann'),
}

let local: LocalDb
let store: SurrealRowStore
let clock: ManualClock
let members: Map<string, TenantMember>
let lookupFails: boolean
let failures: unknown[]

beforeEach(async () => {
  local = (
    await openTestDb({ database: 'tenant', schema: `${readSchema('tenant')}\n${memoTable}` })
  )._unsafeUnwrap()
  store = new SurrealRowStore({ databases: singleDatabase(local), schema: memoSchema })
  clock = manualClock()
  members = new Map([[ann.identity, ann]])
  lookupFails = false
  failures = []
})

afterEach(async () => {
  await local.close()
})

/** The directory as the hub reads it in the tenant's turn: the test's members, one turn at a time. */
const authority: RowAuthority = {
  inTurn: (_key, step) =>
    step({
      tenantId: 'tnt_acme',
      member: (identity) =>
        lookupFails
          ? errAsync(dataError('data:QUERY_FAILED', 'the directory is down'))
          : okAsync(members.get(identity)),
      members: () => okAsync([...members.values()]),
      pendingPurges: () => okAsync([]),
    }),
}

function hub(frameBytes?: number): RowHub {
  return new RowHub({
    store,
    authority,
    schema: memoSchema,
    clock,
    onError: (error) => failures.push(error),
    ...(frameBytes === undefined ? {} : { frameBytes }),
  })
}

/** A subscriber whose socket answers `mode` for every frame, and drains when the test says. */
function subscriber(identity = ann.identity) {
  const sent: RowServerMessage[] = []
  const closed: string[] = []
  let drain: () => void = () => {}
  const state = { mode: 'sent' as 'sent' | 'queued' | 'dropped' }
  const socket: RowSubscriber & { readonly state: typeof state } = {
    id: `sub-of-${identity}`,
    identity,
    state,
    send: (message) => {
      sent.push(message)

      return state.mode
    },
    drained: () =>
      new Promise<void>((resolve) => {
        drain = resolve
      }),
    close: (reason) => closed.push(reason),
  }

  return { socket, sent, closed, drain: () => drain() }
}

function subscribe(inventory: RowsSubscribe['inventory'] = [], sub = 'sub-1'): RowsSubscribe {
  return { type: 'rows-subscribe', region, generation: ann.generation, sub, inventory }
}

/** A memo of `author` with `body`, written as a create would write it. */
async function memo(id: string, author: string, body: string): Promise<void> {
  const doc = new LoroDoc()

  doc.setPeerId(author === ann.identity ? 7 : 8)
  doc.getText('text').insert(0, body)
  doc.commit()

  expect(
    (
      await store.write(
        { kind: 'tenant', id: region },
        {
          table: 'memo',
          id,
          identity: author,
          create: true,
          values: { author: `member:${author}`, body },
          stamps: { author: { counter: 1, peer: author === ann.identity ? '7' : '8' } },
          documents: { body: doc.export({ mode: 'snapshot' }) },
          peers: [author === ann.identity ? '7' : '8'],
        },
      )
    ).isOk(),
  ).toBe(true)
}

/** Lets the hub's turn and sender run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 20))

/** The `rows` frames among `sent`, the parts put back together. */
function framesOf(sent: readonly RowServerMessage[]) {
  const assembly = new PartAssembly()

  return sent.flatMap((message) => {
    if (message.type === 'row-part') {
      const whole = assembly.take(message, message)

      return whole === undefined
        ? []
        : [decodeRowMessage(rowServerMessage, new TextDecoder().decode(whole))._unsafeUnwrap()]
    }

    return [message]
  })
}

const upsertsOf = (sent: readonly RowServerMessage[]) =>
  framesOf(sent).flatMap((frame) => (frame.type === 'rows' ? frame.upserts : []))

const removalsOf = (sent: readonly RowServerMessage[]) =>
  framesOf(sent).flatMap((frame) => (frame.type === 'rows' ? frame.removals : []))

const keysOf = (held: ReadonlyMap<string, unknown>) => [...held.keys()].sort()

describe('RowHub.subscribe', () => {
  it('answers an empty inventory with every row the member reads, each in its form, then complete', async () => {
    await memo('mmo_a', ann.identity, 'mine')
    await memo('mmo_b', 'idn_bob', 'his')

    const rows = hub()
    const { socket, sent } = subscriber()

    rows.subscribe(socket, subscribe())
    await settle()

    const upserts = upsertsOf(sent)

    expect(upserts.map(({ id, form }) => [id, form]).sort()).toEqual([
      ['mmo_a', 'writer'],
      ['mmo_b', 'plain'],
    ])
    const writer = upserts.find(({ id }) => id === 'mmo_a')

    expect(writer?.stamps).toEqual({ author: { counter: 1, peer: '7' } })
    expect(writer?.documents?.['body']).toBeInstanceOf(Uint8Array)

    // A reader's rows carry no stamp and no document.
    const plain = upserts.find(({ id }) => id === 'mmo_b')

    expect(plain?.stamps).toBeUndefined()
    expect(plain?.documents).toBeUndefined()

    const frames = framesOf(sent)

    expect(frames.at(-1)).toMatchObject({ type: 'rows', complete: true })
    expect(frames.slice(0, -1).every((frame) => frame.type === 'rows' && !frame.complete)).toBe(
      true,
    )
    expect(keysOf(rows.held(socket.id, region))).toEqual(['memo:mmo_a', 'memo:mmo_b'])
  })

  it('answers a partial and a stale inventory with the missing and newer rows and the removals of rows the member no longer reads', async () => {
    await memo('mmo_a', ann.identity, 'mine')
    await memo('mmo_b', 'idn_bob', 'his')
    await memo('mmo_c', 'idn_bob', 'more')

    const rows = hub()
    const { socket, sent } = subscriber()

    rows.subscribe(
      socket,
      subscribe([
        // Unchanged: held, nothing sent.
        { table: 'memo', id: 'mmo_a', version: 1, form: 'writer' },
        // Stale: sent again.
        { table: 'memo', id: 'mmo_b', version: 0, form: 'plain' },
        // Gone: removed.
        { table: 'memo', id: 'mmo_gone', version: 3, form: 'plain' },
      ]),
    )
    await settle()

    expect(
      upsertsOf(sent)
        .map(({ id }) => id)
        .sort(),
    ).toEqual(['mmo_b', 'mmo_c'])
    expect(removalsOf(sent)).toEqual([{ table: 'memo', id: 'mmo_gone' }])
    expect(keysOf(rows.held(socket.id, region))).toEqual(['memo:mmo_a', 'memo:mmo_b', 'memo:mmo_c'])
  })

  it('sends the rows held in a form the member no longer has first, as one unit, before the others', async () => {
    await memo('mmo_a', ann.identity, 'mine')
    // Bob's memos are long enough that two take more than one small frame.
    await memo('mmo_b', 'idn_bob', 'b'.repeat(400))
    await memo('mmo_c', 'idn_bob', 'c'.repeat(400))
    await memo('mmo_d', 'idn_bob', 'd'.repeat(400))

    // Small frames: the unit of form changes takes several.
    const rows = hub(1100)
    const { socket, sent } = subscriber()

    rows.subscribe(
      socket,
      subscribe([
        // Held as an admin held them, in the writer form; Ann is a member now.
        { table: 'memo', id: 'mmo_b', version: 1, form: 'writer' },
        { table: 'memo', id: 'mmo_c', version: 1, form: 'writer' },
        { table: 'memo', id: 'mmo_d', version: 1, form: 'writer' },
      ]),
    )
    await settle()

    const frames = framesOf(sent).filter((frame) => frame.type === 'rows')
    const first = frames[0] ?? expect.unreachable('a first frame')
    const unit = frames.filter((frame) => frame.unit === first.unit)

    expect(unit.length).toBeGreaterThan(1)
    expect(unit.map((frame) => frame.last)).toEqual([...unit.slice(1).map(() => false), true])
    expect(unit.flatMap((frame) => frame.upserts.map(({ id, form }) => [id, form])).sort()).toEqual(
      [
        ['mmo_b', 'plain'],
        ['mmo_c', 'plain'],
        ['mmo_d', 'plain'],
      ],
    )
    // The other rows come after, each frame a unit of its own.
    const rest = frames.slice(unit.length)

    expect(rest.flatMap((frame) => frame.upserts.map(({ id }) => id))).toEqual(['mmo_a'])
    expect(rest.every((frame) => frame.last)).toBe(true)
  })

  it('refuses a subscribe of another generation, or of an identity with no membership, forbidden with its sub', async () => {
    const rows = hub()
    const stale = subscriber()

    rows.subscribe(stale.socket, { ...subscribe(), generation: generation('mbr_ann_before') })

    members.delete(ann.identity)

    const outsider = subscriber()

    rows.subscribe(outsider.socket, subscribe([], 'sub-2'))
    await settle()

    expect(stale.sent).toEqual([
      expect.objectContaining({ type: 'row-refused', sub: 'sub-1', reason: 'forbidden' }),
    ])
    expect(outsider.sent).toEqual([
      expect.objectContaining({ type: 'row-refused', sub: 'sub-2', reason: 'forbidden' }),
    ])
    expect(stale.sent[0]).not.toHaveProperty('cid')
  })

  it('fails a subscribe whose membership lookup failed: nothing is sent and the failure is reported', async () => {
    lookupFails = true

    const rows = hub()
    const { socket, sent } = subscriber()

    rows.subscribe(socket, subscribe())
    await settle()

    expect(sent).toEqual([])
    expect(failures).toHaveLength(1)
  })

  it('sends a document larger than a frame as parts of a frame each', async () => {
    await memo('mmo_a', ann.identity, 'x'.repeat(1500))

    const rows = hub(1100)
    const { socket, sent } = subscriber()

    rows.subscribe(socket, subscribe())
    await settle()

    expect(sent.filter(({ type }) => type === 'row-part').length).toBeGreaterThan(1)
    expect(upsertsOf(sent).map(({ id }) => id)).toEqual(['mmo_a'])
  })
})

describe('RowHub, its sends', () => {
  it('sends the next frame at once after a frame the socket took, and only once it drained after one it queued', async () => {
    await memo('mmo_a', ann.identity, 'one')
    await memo('mmo_b', ann.identity, 'two')

    const rows = hub(1100)
    const { socket, sent, drain } = subscriber()

    socket.state.mode = 'queued'
    rows.subscribe(socket, subscribe())
    await settle()

    expect(sent).toHaveLength(1)

    drain()
    await settle()

    expect(sent).toHaveLength(2)
  })

  it('advances the held set for a unit only once its last frame was handed over', async () => {
    await memo('mmo_a', ann.identity, 'one')
    await memo('mmo_b', ann.identity, 'two')

    const rows = hub(1100)
    const { socket, drain } = subscriber()

    socket.state.mode = 'queued'
    rows.subscribe(socket, subscribe())
    await settle()

    // The first unit's one frame went out: it is held; the second is not yet.
    expect(rows.held(socket.id, region).size).toBe(1)

    drain()
    await settle()

    expect(rows.held(socket.id, region).size).toBe(2)
  })

  it('closes a subscriber whose socket does not drain within the stall time, the stalled unit never held', async () => {
    await memo('mmo_a', ann.identity, 'one')
    await memo('mmo_b', ann.identity, 'two')

    const rows = hub(1100)
    const { socket, closed } = subscriber()

    socket.state.mode = 'queued'
    rows.subscribe(socket, subscribe())
    await settle()
    await clock.advance(ROW_UNIT_STALL_MS)
    await settle()

    // The first unit was handed over; the second waited for a drain that never came.
    expect(closed).toHaveLength(1)
    expect(rows.held(socket.id, region).size).toBe(1)
  })

  it('closes a subscriber whose socket dropped a frame, and holds nothing of that unit', async () => {
    await memo('mmo_a', ann.identity, 'one')

    const rows = hub()
    const { socket, closed } = subscriber()

    socket.state.mode = 'dropped'
    rows.subscribe(socket, subscribe())
    await settle()

    expect(closed).toHaveLength(1)
    expect(rows.held(socket.id, region).size).toBe(0)
  })

  it('keeps what a socket dropped midway took, and answers the next subscribe with the rest alone', async () => {
    await memo('mmo_a', ann.identity, 'one')
    await memo('mmo_b', ann.identity, 'two')
    await memo('mmo_c', ann.identity, 'three')

    const rows = hub(1100)
    const first = subscriber()

    first.socket.state.mode = 'queued'
    rows.subscribe(first.socket, subscribe())
    await settle()

    // One unit went out before the socket fell; the device holds its row.
    const received = upsertsOf(first.sent)

    expect(received).toHaveLength(1)
    rows.forget(first.socket.id)

    const again = subscriber()

    rows.subscribe(
      again.socket,
      subscribe(
        received.map(({ table, id, version, form }) => ({ table, id, version, form })),
        'sub-2',
      ),
    )
    await settle()

    expect(
      upsertsOf(again.sent)
        .map(({ id }) => id)
        .sort(),
    ).toEqual(['mmo_a', 'mmo_b', 'mmo_c'].filter((id) => id !== received[0]?.id))
  })
})

const bob: TenantMember = {
  identity: 'idn_bob',
  role: CONTRACT_ROLES.member,
  generation: generation('mbr_bob'),
}

/** Bob's subscribe of the region with `inventory`. */
const bobSubscribes = (inventory: RowsSubscribe['inventory'] = []): RowsSubscribe => ({
  ...subscribe(inventory),
  generation: bob.generation,
})

/** A command of Ann on her subscription `sub-1`, an update of `mmo_a` unless `over` says otherwise. */
function rowCommand(over: Partial<RowCommand> = {}): RowCommand {
  return {
    type: 'row-command',
    region,
    generation: ann.generation,
    sub: 'sub-1',
    cid: 'cmd-1',
    table: 'memo',
    op: 'update',
    id: 'mmo_a',
    sets: [],
    documents: [],
    ...over,
  }
}

/** Ann's create of a memo with `body`, under a fresh id bound to her, written by peer 7. */
async function annCreates(body: string, cid = 'cmd-create'): Promise<RowCommand> {
  const { id, seed } = await allocateBoundId('mmo', ann.identity)
  const doc = new LoroDoc()

  doc.setPeerId(7)
  const base = Uint8Array.from(doc.version().encode())

  doc.getText('text').insert(0, body)
  doc.commit()

  return rowCommand({
    op: 'create',
    cid,
    id,
    seed,
    sets: [{ field: 'author', value: `member:${ann.identity}`, stamp: { counter: 1, peer: '7' } }],
    documents: [{ field: 'body', update: Uint8Array.from(doc.export({ mode: 'update' })), base }],
  })
}

/** Where in `sent` the first `rows` frame naming `id` (an upsert, or a removal) stands. */
const rowAt = (sent: readonly RowServerMessage[], id: string, kind: 'upserts' | 'removals') =>
  sent.findIndex((message) => message.type === 'rows' && message[kind].some((row) => row.id === id))

type Answer = { readonly cid: string; readonly outcome?: string; readonly reason?: string }

/** The answers to commands among `sent`: each ack's outcome, each refusal's reason. */
const answersOf = (sent: readonly RowServerMessage[]): Answer[] =>
  sent.flatMap((message): Answer[] =>
    message.type === 'row-ack'
      ? [{ cid: message.cid, outcome: message.outcome }]
      : message.type === 'row-refused' && message.cid !== undefined
        ? [{ cid: message.cid, reason: message.reason }]
        : [],
  )

/** Ann and Bob, each with a complete subscription to the region. */
async function annAndBob(frameBytes?: number) {
  members.set(bob.identity, bob)

  const rows = hub(frameBytes)
  const a = subscriber()
  const b = subscriber(bob.identity)

  rows.subscribe(a.socket, subscribe())
  rows.subscribe(b.socket, bobSubscribes())
  await settle()

  return { rows, a, b }
}

describe('RowHub.command', () => {
  it('creates a row: the sender receives it before its ack, and every other reader receives it', async () => {
    const { rows, a, b } = await annAndBob()
    const create = await annCreates('hello')

    rows.command(a.socket, create)
    await settle()

    const ack = a.sent.findIndex((message) => message.type === 'row-ack')

    expect(rowAt(a.sent, create.id, 'upserts')).toBeGreaterThan(-1)
    expect(rowAt(a.sent, create.id, 'upserts')).toBeLessThan(ack)
    expect(answersOf(a.sent)).toEqual([{ cid: 'cmd-create', outcome: 'written' }])
    expect(upsertsOf(a.sent).find(({ id }) => id === create.id)).toMatchObject({
      version: 1,
      form: 'writer',
      values: { author: 'member:idn_ann', body: 'hello' },
    })
    expect(upsertsOf(b.sent).find(({ id }) => id === create.id)).toMatchObject({
      version: 1,
      form: 'plain',
      values: { body: 'hello' },
    })
    expect(rows.held(a.socket.id, region).get(`memo:${create.id}`)).toEqual({
      version: 1,
      form: 'writer',
    })
    expect(failures).toEqual([])
  })

  it('updates and deletes a row: each post-state reaches the sender before its ack, and every other reader', async () => {
    const { rows, a, b } = await annAndBob()
    const create = await annCreates('hello')

    rows.command(a.socket, create)
    await settle()
    rows.command(
      a.socket,
      rowCommand({
        cid: 'cmd-tag',
        id: create.id,
        sets: [{ field: 'tag', value: 'draft', stamp: { counter: 2, peer: '7' } }],
      }),
    )
    await settle()

    expect(
      upsertsOf(b.sent)
        .filter(({ id }) => id === create.id)
        .map(({ version }) => version),
    ).toEqual([1, 2])
    const tagAck = a.sent.findIndex(
      (message) => message.type === 'row-ack' && message.cid === 'cmd-tag',
    )
    const tagged = a.sent.findIndex(
      (message) => message.type === 'rows' && message.upserts.some(({ version }) => version === 2),
    )

    expect(tagged).toBeGreaterThan(-1)
    expect(tagged).toBeLessThan(tagAck)

    a.sent.length = 0
    rows.command(a.socket, rowCommand({ cid: 'cmd-delete', op: 'delete', id: create.id }))
    await settle()

    expect(rowAt(a.sent, create.id, 'removals')).toBe(0)
    expect(answersOf(a.sent)).toEqual([{ cid: 'cmd-delete', outcome: 'deleted' }])
    expect(removalsOf(b.sent).map(({ id }) => id)).toEqual([create.id])
    expect(
      (await store.tombstoned({ kind: 'tenant', id: region }, 'memo', create.id))._unsafeUnwrap(),
    ).toBe(true)
    expect(rows.held(b.socket.id, region).has(`memo:${create.id}`)).toBe(false)
  })

  it('refuses a create whose id is not bound to its creator forbidden, before it looks the row up', async () => {
    members.set(bob.identity, bob)

    const looked: string[] = []
    const spied: RowStore = {
      rows: (at, table) => store.rows(at, table),
      row: (at, table, id) => {
        looked.push(id)

        return store.row(at, table, id)
      },
      write: (at, write) => store.write(at, write),
      remove: (at, table, id) => store.remove(at, table, id),
      tombstoned: (at, table, id) => {
        looked.push(id)

        return store.tombstoned(at, table, id)
      },
    }
    const rows = new RowHub({
      store: spied,
      authority,
      schema: memoSchema,
      clock,
      onError: (error) => failures.push(error),
    })
    const a = subscriber()

    rows.subscribe(a.socket, subscribe())
    await settle()

    const bobs = await allocateBoundId('mmo', bob.identity)
    const create = await annCreates('hello')

    rows.command(a.socket, { ...create, cid: 'cmd-bobs', id: bobs.id, seed: bobs.seed })
    rows.command(a.socket, { ...create, cid: 'cmd-unseeded', seed: undefined })
    await settle()

    // The spec's directory takes no turns, so the two answers come in either order.
    expect(answersOf(a.sent).sort((x, y) => x.cid.localeCompare(y.cid))).toEqual([
      { cid: 'cmd-bobs', reason: 'forbidden' },
      { cid: 'cmd-unseeded', reason: 'forbidden' },
    ])
    expect(looked).toEqual([])
  })

  it("refuses a command off its connection's current complete subscription not-subscribed, and one of another generation forbidden", async () => {
    await memo('mmo_a', ann.identity, 'one')
    await memo('mmo_b', ann.identity, 'two')

    const rows = hub(1100)
    const a = subscriber()

    rows.command(a.socket, rowCommand({ cid: 'cmd-early' }))
    await settle()

    // The answer stalls after its first unit: the subscription is not complete.
    a.socket.state.mode = 'queued'
    rows.subscribe(a.socket, subscribe())
    await settle()
    rows.command(a.socket, rowCommand({ cid: 'cmd-incomplete' }))
    await settle()

    a.socket.state.mode = 'sent'
    a.drain()
    await settle()
    rows.command(a.socket, rowCommand({ cid: 'cmd-old-sub', sub: 'sub-0' }))
    rows.command(
      a.socket,
      rowCommand({ cid: 'cmd-old-generation', generation: generation('mbr_ann_before') }),
    )
    await settle()

    expect(answersOf(a.sent)).toEqual([
      { cid: 'cmd-early', reason: 'not-subscribed' },
      { cid: 'cmd-incomplete', reason: 'not-subscribed' },
      { cid: 'cmd-old-sub', reason: 'not-subscribed' },
      { cid: 'cmd-old-generation', reason: 'forbidden' },
    ])
  })

  it('refuses a write under a peer another identity writes as forbidden: nothing is written or sent to others', async () => {
    await memo('mmo_a', ann.identity, 'mine')
    await memo('mmo_b', bob.identity, 'his')

    const { rows, a, b } = await annAndBob()
    const before = b.sent.length

    rows.command(
      a.socket,
      rowCommand({ sets: [{ field: 'tag', value: 'stolen', stamp: { counter: 5, peer: '8' } }] }),
    )
    await settle()

    expect(answersOf(a.sent)).toEqual([{ cid: 'cmd-1', reason: 'forbidden' }])
    expect(b.sent).toHaveLength(before)
    expect(
      (await store.row({ kind: 'tenant', id: region }, 'memo', 'mmo_a'))._unsafeUnwrap()?.version,
    ).toBe(1)
  })

  it('refuses a create the table refuses as invalid, writing nothing', async () => {
    const { rows, a } = await annAndBob()
    const create = await annCreates('hello')

    rows.command(a.socket, { ...create, documents: [] })
    await settle()

    expect(answersOf(a.sent)).toEqual([{ cid: 'cmd-create', reason: 'invalid' }])
    expect(
      (await store.row({ kind: 'tenant', id: region }, 'memo', create.id))._unsafeUnwrap(),
    ).toBeUndefined()
  })

  it('answers a command replayed after a hub restart that followed its commit with its ack alone', async () => {
    const first = await annAndBob()
    const create = await annCreates('hello')

    first.rows.command(first.a.socket, create)
    await settle()
    first.rows.close()

    const rows = hub()
    const a = subscriber()

    rows.subscribe(
      a.socket,
      subscribe([{ table: 'memo', id: create.id, version: 1, form: 'writer' }]),
    )
    await settle()
    a.sent.length = 0
    rows.command(a.socket, create)
    await settle()

    expect(a.sent.map(({ type }) => type)).toEqual(['row-ack'])
    expect(answersOf(a.sent)).toEqual([{ cid: 'cmd-create', outcome: 'written' }])
    expect(
      (await store.row({ kind: 'tenant', id: region }, 'memo', create.id))._unsafeUnwrap()?.version,
    ).toBe(1)
  })

  it('queues a delete behind the create a stalled socket still holds back, so the device ends without the row', async () => {
    const { rows, a, b } = await annAndBob()
    const first = await annCreates('first', 'cmd-first')
    const second = await annCreates('second', 'cmd-second')

    b.socket.state.mode = 'queued'
    rows.command(a.socket, first)
    await settle()
    rows.command(a.socket, second)
    await settle()
    rows.command(a.socket, rowCommand({ cid: 'cmd-delete', op: 'delete', id: second.id }))
    await settle()

    // The second create is still queued for Bob behind the first; its removal is queued behind it.
    expect(rowAt(b.sent, second.id, 'upserts')).toBe(-1)

    b.socket.state.mode = 'sent'
    b.drain()
    await settle()

    expect(rowAt(b.sent, second.id, 'upserts')).toBeGreaterThan(-1)
    expect(rowAt(b.sent, second.id, 'removals')).toBeGreaterThan(
      rowAt(b.sent, second.id, 'upserts'),
    )
    expect(keysOf(rows.held(b.socket.id, region))).toEqual([`memo:${first.id}`])
  })

  it('sends a later loss to a device whose inventory matched the row unchanged', async () => {
    await memo('mmo_b', bob.identity, 'his')
    members.set(bob.identity, bob)

    const rows = hub()
    const a = subscriber()
    const b = subscriber(bob.identity)

    rows.subscribe(a.socket, subscribe([{ table: 'memo', id: 'mmo_b', version: 1, form: 'plain' }]))
    rows.subscribe(b.socket, bobSubscribes())
    await settle()

    expect(upsertsOf(a.sent)).toEqual([])

    rows.command(b.socket, {
      ...rowCommand({ op: 'delete', id: 'mmo_b' }),
      generation: bob.generation,
    })
    await settle()

    expect(removalsOf(a.sent).map(({ id }) => id)).toEqual(['mmo_b'])
  })
})
