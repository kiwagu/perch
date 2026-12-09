import { LoroDoc } from 'loro-crdt'
import { errAsync, okAsync } from 'neverthrow'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { dataError, type LocalDb } from '@workspace/data'
import { openTestDb, readSchema } from '@workspace/data/testing'
import { CONTRACT_ROLES } from '@workspace/kernel'

import memoTable from '../../__fixtures__/memo.surql'
import { memoSchema } from '../../__fixtures__/row-memo'
import type { MembershipGeneration } from '../../protocol'
import {
  decodeRowMessage,
  PartAssembly,
  ROW_UNIT_STALL_MS,
  type RowServerMessage,
  type RowsSubscribe,
  rowServerMessage,
} from '../../rows'
import { type ManualClock, manualClock } from '../../testing'
import { singleDatabase } from '../region-databases'

import { SurrealRowStore } from './adapters/surreal-row-store'
import type { RowAuthority, TenantMember } from './row-authority.port'
import { RowHub, type RowSubscriber } from './row-hub'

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
