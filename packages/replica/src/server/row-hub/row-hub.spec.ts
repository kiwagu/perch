import { LoroDoc } from 'loro-crdt'
import { errAsync, okAsync, ResultAsync } from 'neverthrow'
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
import type { RowAuthority, TenantMember, TenantTurn } from './row-authority.port'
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
let rosterFails: boolean
let failures: unknown[]

beforeEach(async () => {
  local = (
    await openTestDb({ database: 'tenant', schema: `${readSchema('tenant')}\n${memoTable}` })
  )._unsafeUnwrap()
  store = new SurrealRowStore({ databases: singleDatabase(local), schema: memoSchema })
  clock = manualClock()
  members = new Map([[ann.identity, ann]])
  lookupFails = false
  rosterFails = false
  failures = []
  running.clear()
})

afterEach(async () => {
  await local.close()
})

/** The directory as a step reads it in the tenant's turn: the test's members. */
const turn: TenantTurn = {
  tenantId: 'tnt_acme',
  member: (identity) =>
    lookupFails
      ? errAsync(dataError('data:QUERY_FAILED', 'the directory is down'))
      : okAsync(members.get(identity)),
  members: () =>
    rosterFails
      ? errAsync(dataError('data:QUERY_FAILED', 'the directory is down'))
      : okAsync([...members.values()]),
  pendingPurges: () => okAsync([]),
}

/** The turns the hub entered that have not ended yet. */
const running = new Set<Promise<void>>()

/** `inner`, with each turn it runs kept in `running` until it ends. */
function tracked(inner: RowAuthority): RowAuthority {
  return {
    inTurn: (key, step) => {
      const result = inner.inTurn(key, step)
      const ended: Promise<void> = Promise.resolve(result).then(() => {
        running.delete(ended)
      })

      running.add(ended)

      return result
    },
  }
}

/** The directory's turns as the hub enters them; this one takes none, each step runs at once. */
const authority = tracked({ inTurn: (_key, step) => step(turn) })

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

/**
 * Waits for every turn the hub entered to end, then for its senders: once a turn ended they run on
 * promise callbacks alone, so the next task finds them done or waiting for a drain.
 */
async function settle(): Promise<void> {
  while (running.size > 0) {
    await Promise.all(running)
  }

  await new Promise((resolve) => setImmediate(resolve))
}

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

  it('fails a subscribe whose membership lookup failed: nothing is sent, the failure is reported and the connection closes', async () => {
    lookupFails = true

    const rows = hub()
    const { socket, sent, closed } = subscriber()

    rows.subscribe(socket, subscribe())
    await settle()

    expect(sent).toEqual([])
    expect(failures).toHaveLength(1)
    expect(closed).toEqual(['failed'])
  })

  it('registers nothing for a connection that closed while its subscribe waited for the turn', async () => {
    await memo('mmo_a', ann.identity, 'one')

    let open: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      open = resolve
    })
    const rows = new RowHub({
      store,
      authority: tracked({
        inTurn: (_key, step) => ResultAsync.fromSafePromise(gate).andThen(() => step(turn)),
      }),
      schema: memoSchema,
      clock,
      onError: (error) => failures.push(error),
    })
    const { socket, sent } = subscriber()

    rows.subscribe(socket, subscribe())
    rows.forget(socket.id)
    open()
    await settle()

    expect(sent).toEqual([])
    expect(rows.projected(socket.id, region).size).toBe(0)
    expect(rows.held(socket.id, region).size).toBe(0)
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
  it('reports a command whose write failed and closes the connection, answering nothing', async () => {
    const failing: RowStore = {
      rows: (at, table) => store.rows(at, table),
      row: (at, table, id) => store.row(at, table, id),
      write: () => errAsync(dataError('data:WRITE_FAILED', 'the database is down')),
      remove: (at, table, id) => store.remove(at, table, id),
      tombstoned: (at, table, id) => store.tombstoned(at, table, id),
    }
    const rows = new RowHub({
      store: failing,
      authority,
      schema: memoSchema,
      clock,
      onError: (error) => failures.push(error),
    })
    const a = subscriber()

    rows.subscribe(a.socket, subscribe())
    await settle()

    const answered = a.sent.length

    rows.command(a.socket, await annCreates('hello'))
    await settle()

    expect(a.sent.slice(answered)).toEqual([])
    expect(failures).toEqual([expect.objectContaining({ code: 'data:WRITE_FAILED' })])
    expect(a.closed).toEqual(['failed'])
  })

  it('writes nothing for a command whose roster read failed: no device is left behind a write it never received', async () => {
    const { rows, a, b } = await annAndBob()
    const command = await annCreates('hello')
    const [answeredA, answeredB] = [a.sent.length, b.sent.length]

    rosterFails = true
    rows.command(a.socket, command)
    await settle()

    expect(
      (await store.row({ kind: 'tenant', id: region }, 'memo', command.id))._unsafeUnwrap(),
    ).toBe(undefined)
    expect(a.sent.slice(answeredA)).toEqual([])
    expect(b.sent.slice(answeredB)).toEqual([])
    expect(a.closed).toEqual(['failed'])
  })

  it('asks every other device of the region to subscribe again when a write may have committed but its answer was lost', async () => {
    members.set(bob.identity, bob)

    const lossy: RowStore = {
      rows: (at, table) => store.rows(at, table),
      row: (at, table, id) => store.row(at, table, id),
      write: (at, write) => store.write(at, write),
      remove: (at, table, id) =>
        store
          .remove(at, table, id)
          .andThen(() => errAsync(dataError('data:WRITE_FAILED', 'the connection dropped'))),
      tombstoned: (at, table, id) => store.tombstoned(at, table, id),
    }
    const rows = new RowHub({
      store: lossy,
      authority,
      schema: memoSchema,
      clock,
      onError: (error) => failures.push(error),
    })
    const a = subscriber()
    const b = subscriber(bob.identity)
    const create = await annCreates('hello')

    rows.subscribe(a.socket, subscribe())
    rows.subscribe(b.socket, bobSubscribes())
    await settle()
    rows.command(a.socket, create)
    await settle()

    const answered = b.sent.length

    rows.command(a.socket, rowCommand({ cid: 'cmd-delete', op: 'delete', id: create.id }))
    await settle()

    // The tombstone committed; Bob's device is told to subscribe again, so its inventory loses it.
    expect(b.sent.slice(answered)).toEqual([
      expect.objectContaining({ type: 'row-refused', reason: 'not-subscribed' }),
    ])
    expect(b.sent.at(-1)).not.toHaveProperty('cid')
    expect(rows.held(b.socket.id, region).size).toBe(0)
    expect(a.closed).toEqual(['failed'])
  })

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

const ada: TenantMember = {
  identity: 'idn_ada',
  role: CONTRACT_ROLES.admin,
  generation: generation('mbr_ada'),
}

/** Ada's subscribe of the region with `inventory`, as `sub`. */
const adaSubscribes = (
  inventory: RowsSubscribe['inventory'] = [],
  sub = 'sub-ada',
): RowsSubscribe => ({
  ...subscribe(inventory, sub),
  generation: ada.generation,
})

/** `member`, demoted to an ordinary member in the directory. */
const demoted = (member: TenantMember): TenantMember => ({ ...member, role: CONTRACT_ROLES.member })

/** The frames among `sent` after the first `from` of them. */
const after = (sent: readonly RowServerMessage[], from: number) => sent.slice(from)

describe('RowHub, a membership change in the tenant turn', () => {
  it("ends a demoted member's subscription with one row-refused frame, and its resubscribe recomputes every row in the new form as one unit", async () => {
    await memo('mmo_a', ann.identity, 'x'.repeat(700))
    await memo('mmo_b', ann.identity, 'y'.repeat(700))
    members.set(ada.identity, ada)

    const rows = hub(1100)
    const a = subscriber(ada.identity)

    rows.subscribe(a.socket, adaSubscribes())
    await settle()

    const answered = a.sent.length

    expect(upsertsOf(a.sent).map(({ form }) => form)).toEqual(['writer', 'writer'])

    members.set(ada.identity, demoted(ada))
    rows.fenceMember(region, ada.identity)
    await rows.reconcileMember(turn, region, ada.identity)
    await settle()

    expect(after(a.sent, answered)).toEqual([
      {
        type: 'row-refused',
        region,
        generation: ada.generation,
        sub: 'sub-ada',
        reason: 'not-subscribed',
      },
    ])

    const inventory = upsertsOf(a.sent).map(({ table, id, version, form }) => ({
      table,
      id,
      version,
      form,
    }))
    const resubscribed = a.sent.length

    rows.subscribe(a.socket, adaSubscribes(inventory, 'sub-ada-2'))
    await settle()

    const frames = framesOf(after(a.sent, resubscribed)).filter((frame) => frame.type === 'rows')
    const changed = frames.filter((frame) => frame.upserts.length > 0)

    expect(changed.length).toBeGreaterThan(1)
    expect(new Set(changed.map((frame) => frame.unit)).size).toBe(1)
    expect(changed.map((frame) => frame.last)).toEqual([...changed.slice(1).map(() => false), true])
    expect(
      changed.flatMap((frame) => frame.upserts).map(({ id, form, stamps }) => [id, form, stamps]),
    ).toEqual([
      ['mmo_a', 'plain', undefined],
      ['mmo_b', 'plain', undefined],
    ])
  })

  it('fences a unit sent halfway: its rest is never sent, the queued ack is dropped, and the projected set falls back to the held one', async () => {
    members.set(ada.identity, ada)

    const { rows, a } = await annAndBob(1100)
    const admin = subscriber(ada.identity)

    rows.subscribe(admin.socket, adaSubscribes())
    await settle()
    admin.socket.state.mode = 'queued'
    a.socket.state.mode = 'queued'

    const create = await annCreates('x'.repeat(1500))
    const ackless = a.sent.length

    rows.command(a.socket, create)
    await settle()

    // One part of the row went to each socket, which has not drained.
    expect(admin.sent.filter(({ type }) => type === 'row-part')).toHaveLength(1)

    rows.fenceMember(region, ada.identity)
    rows.fenceMember(region, ann.identity)
    admin.socket.state.mode = 'sent'
    a.socket.state.mode = 'sent'
    admin.drain()
    a.drain()
    await settle()

    expect(admin.sent.filter(({ type }) => type === 'row-part')).toHaveLength(1)
    expect(after(a.sent, ackless).some(({ type }) => type === 'row-ack')).toBe(false)
    expect(rows.held(admin.socket.id, region).has(`memo:${create.id}`)).toBe(false)
    expect(rows.projected(admin.socket.id, region).has(`memo:${create.id}`)).toBe(false)
  })

  it('fences a subscription before its complete went: the units handed over stay held, the rest goes, and it ends the same way', async () => {
    await memo('mmo_a', ann.identity, 'one')
    await memo('mmo_b', ann.identity, 'two')
    await memo('mmo_c', ann.identity, 'three')
    members.set(ada.identity, ada)

    const rows = hub(1100)
    const a = subscriber(ada.identity)

    a.socket.state.mode = 'queued'
    rows.subscribe(a.socket, adaSubscribes())
    await settle()
    rows.fenceMember(region, ada.identity)

    expect(rows.held(a.socket.id, region).size).toBe(1)

    a.socket.state.mode = 'sent'
    a.drain()
    await rows.reconcileMember(turn, region, ada.identity)
    await settle()

    expect(upsertsOf(a.sent)).toHaveLength(1)
    expect(a.sent.at(-1)).toMatchObject({
      type: 'row-refused',
      sub: 'sub-ada',
      reason: 'not-subscribed',
    })
    expect(framesOf(a.sent).some((frame) => frame.type === 'rows' && frame.complete)).toBe(false)
  })

  it("closes an ended member's subscriptions without a frame, and sends it nothing after", async () => {
    const { rows, a, b } = await annAndBob()
    const answered = b.sent.length

    members.delete(bob.identity)
    rows.fenceMember(region, bob.identity)
    await rows.reconcileMember(turn, region, bob.identity)
    rows.command(a.socket, await annCreates('after'))
    await settle()

    expect(b.sent).toHaveLength(answered)
    expect(rows.held(b.socket.id, region).size).toBe(0)
    expect(answersOf(a.sent)).toEqual([{ cid: 'cmd-create', outcome: 'written' }])
  })

  it('sends a fenced subscription nothing until it is reconciled', async () => {
    const { rows, a, b } = await annAndBob()
    const answered = b.sent.length

    rows.fenceMember(region, bob.identity)
    rows.command(a.socket, await annCreates('while fenced'))
    await settle()

    expect(b.sent).toHaveLength(answered)
  })

  it('takes no command on a fenced subscription: nothing is written or sent to others', async () => {
    const { rows, a, b } = await annAndBob()
    const answered = b.sent.length
    const create = await annCreates('while fenced')

    rows.fenceMember(region, ann.identity)
    rows.command(a.socket, create)
    await settle()

    expect(
      (await store.row({ kind: 'tenant', id: region }, 'memo', create.id))._unsafeUnwrap(),
    ).toBeUndefined()
    expect(b.sent).toHaveLength(answered)
  })

  it("asks a member's fenced subscription to subscribe again when its membership could not be read", async () => {
    const { rows, b } = await annAndBob()

    rows.fenceMember(region, bob.identity)
    lookupFails = true
    await rows.reconcileMember(turn, region, bob.identity)
    await settle()

    expect(b.sent.at(-1)).toEqual(
      expect.objectContaining({ type: 'row-refused', sub: 'sub-1', reason: 'not-subscribed' }),
    )
    expect(rows.held(b.socket.id, region).size).toBe(0)
    expect(failures).toEqual([expect.objectContaining({ code: 'data:QUERY_FAILED' })])
  })

  it('asks every other subscription to subscribe again when the roster of a reconcile could not be read, and reports it', async () => {
    const { rows, a } = await annAndBob()

    rows.fenceMember(region, bob.identity)
    rosterFails = true
    await rows.reconcileMember(turn, region, bob.identity)
    await settle()

    expect(a.sent.at(-1)).toEqual(
      expect.objectContaining({ type: 'row-refused', sub: 'sub-1', reason: 'not-subscribed' }),
    )
    expect(rows.held(a.socket.id, region).size).toBe(0)
    expect(failures).toEqual([expect.objectContaining({ code: 'data:QUERY_FAILED' })])
  })

  it('brings another connection to what the directory committed, a loss larger than a frame going as one unit', async () => {
    // Only admins read every memo here; a member reads its own.
    const adminsRead = {
      ...memoSchema,
      memo: { ...memoSchema['memo']!, read: { roles: [CONTRACT_ROLES.admin] } },
    }
    const ids = Array.from({ length: 30 }, (_, at) => `mmo_${String(at).padStart(2, '0')}`)

    for (const id of ids) {
      await memo(id, ann.identity, id)
    }

    members.set(ada.identity, ada)
    members.set(bob.identity, { ...bob, role: CONTRACT_ROLES.admin })

    const rows = new RowHub({
      store: new SurrealRowStore({ databases: singleDatabase(local), schema: adminsRead }),
      authority,
      schema: adminsRead,
      clock,
      onError: (error) => failures.push(error),
      frameBytes: 1100,
    })
    const b = subscriber(bob.identity)

    rows.subscribe(b.socket, bobSubscribes())
    await settle()
    expect(upsertsOf(b.sent)).toHaveLength(30)

    const answered = b.sent.length

    // Ada leaves; the same write also demoted Bob, whose connection is not the member's.
    members.delete(ada.identity)
    members.set(bob.identity, bob)
    rows.fenceMember(region, ada.identity)
    await rows.reconcileMember(turn, region, ada.identity)
    await settle()

    const losses = framesOf(after(b.sent, answered)).filter((frame) => frame.type === 'rows')

    expect(losses.length).toBeGreaterThan(1)
    expect(new Set(losses.map((frame) => frame.type === 'rows' && frame.unit)).size).toBe(1)
    expect(removalsOf(losses).map(({ id }) => id)).toEqual(ids)
    expect(rows.held(b.socket.id, region).size).toBe(0)
  })

  it('runs the fence and the reconcile inside the turn a membership path holds, without waiting for itself', async () => {
    let queue: Promise<unknown> = Promise.resolve()
    const serial = tracked({
      inTurn: (_key, step) => {
        const run = queue.then(() => step(turn))

        queue = run.catch(() => undefined)

        return new ResultAsync(run)
      },
    })
    const rows = new RowHub({
      store,
      authority: serial,
      schema: memoSchema,
      clock,
      onError: (error) => failures.push(error),
    })
    const b = subscriber(bob.identity)

    members.set(bob.identity, bob)
    rows.subscribe(b.socket, bobSubscribes())
    await settle()

    const path = serial.inTurn('acme', (held) => {
      rows.fenceMember(region, bob.identity)

      return ResultAsync.fromSafePromise(rows.reconcileMember(held, region, bob.identity))
    })

    // A step that asked for its own turn would never end, and the spec would time out.
    expect((await path).isOk()).toBe(true)
  })

  it('retires every subscription of a tenant that is gone, without a frame', async () => {
    const { rows, a, b } = await annAndBob()
    const sent = [a.sent.length, b.sent.length]

    rows.retireTenant(region)
    await settle()

    expect([a.sent.length, b.sent.length]).toEqual(sent)
    expect(rows.held(a.socket.id, region).size + rows.held(b.socket.id, region).size).toBe(0)
  })
})
