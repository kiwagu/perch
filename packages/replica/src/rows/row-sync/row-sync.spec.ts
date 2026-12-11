import type { ResultAsync } from 'neverthrow'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { DataError, LocalDb } from '@workspace/data'
import { interceptQueries, openTestDb, readSchema } from '@workspace/data/testing'

import memoTable from '../../__fixtures__/memo.surql'
import memoViewStatement from '../../__fixtures__/memo-view.surql'
import { memoCommands, memoSchema } from '../../__fixtures__/row-memo'
import { type WatchedRowStore, watchedRowStore } from '../../__fixtures__/watched-row-store'
import type { MembershipGeneration } from '../../protocol'
import type { ChannelState } from '../../sync'
import { FakeLocks } from '../../testing'
import { LocalRowStore } from '../adapters/local-row-store'
import type { RowClientMessage, RowServerMessage, RowUpsert } from '../messages'
import { RowWritePath } from '../row-write-path'

import { createRowSync, type RowSync, type RowSyncRefusal } from './index'

const region = 'tenant:acme'
const generation: MembershipGeneration = { at: '2026-12-09T10:00:00Z', id: 'mbr_ann' }

let local: LocalDb
let store: LocalRowStore
let locks: FakeLocks
let watched: WatchedRowStore
let path: RowWritePath
let channel: ReturnType<typeof fakeChannel>
let refusals: RowSyncRefusal[]
let sync: RowSync
/** Answers a promise that holds the store's query `text` in flight until it settles, or nothing. */
let hold: ((text: string) => Promise<void> | undefined) | undefined

/** The gateway's side of a device's socket, driven by the spec. */
function fakeChannel() {
  const sent: RowClientMessage[] = []
  const rowListeners = new Set<(message: RowServerMessage) => void>()
  const channelListeners = new Set<(state: ChannelState) => void>()
  const state = { up: true, reconnects: 0, attempts: 0 }

  return {
    sent,
    state,
    sendRow: (message: RowClientMessage) => {
      state.attempts += 1

      if (state.up) {
        sent.push(message)
      }

      return state.up
    },
    onRowMessage: (listener: (message: RowServerMessage) => void) => {
      rowListeners.add(listener)

      return () => rowListeners.delete(listener)
    },
    onChannel: (listener: (next: ChannelState) => void) => {
      channelListeners.add(listener)

      return () => channelListeners.delete(listener)
    },
    reconnect: () => {
      state.reconnects += 1
    },
    /** The gateway sends `message`. */
    push: (message: RowServerMessage) => {
      for (const listener of rowListeners) {
        listener(message)
      }
    },
    /** The channel goes up or down. */
    to: (next: ChannelState) => {
      state.up = next === 'up'

      for (const listener of channelListeners) {
        listener(next)
      }
    },
  }
}

beforeEach(async () => {
  local = (
    await openTestDb({ database: 'tenant', schema: `${readSchema('tenant')}\n${memoTable}` })
  )._unsafeUnwrap()
  locks = new FakeLocks()
  hold = undefined
  store = new LocalRowStore({
    local: interceptQueries(local, (text) => hold?.(text)),
    schema: memoSchema,
    locks,
    lockName: 'rows',
  })
  watched = watchedRowStore(store)
  path = new RowWritePath({
    store,
    schema: memoSchema,
    peers: { stamp: '41', documentOf: () => '42' },
  })
  channel = fakeChannel()
  refusals = []
  sync = createRowSync({
    region,
    generation,
    local: watched.store,
    transport: channel,
    onRefused: (refusal) => refusals.push(refusal),
    onChanged: () => {},
    inventoryLimitBytes: 600,
  })
})

afterEach(async () => {
  sync.stop()
  await local.close()
})

/** Waits for `pending` and answers its value; a failure fails the spec. */
const done = async <T>(pending: ResultAsync<T, DataError>): Promise<T> =>
  (await pending)._unsafeUnwrap()

/** Waits for the row sync's local work: what it was handed so far is done. */
const settle = () => watched.idle()

const subscribes = () =>
  channel.sent.flatMap((message) => (message.type === 'rows-subscribe' ? [message] : []))

const commands = () =>
  channel.sent.flatMap((message) => (message.type === 'row-command' ? [message] : []))

const currentSub = () => subscribes().at(-1)?.sub ?? ''

/** Ann's memo as the gateway sends it to her, a writer. */
const memo = (id: string, version: number, over: Partial<RowUpsert> = {}): RowUpsert => ({
  table: 'memo',
  id,
  version,
  form: 'writer',
  values: { author: 'member:idn_ann', body: `body of ${id}`, tag: 'draft' },
  stamps: { tag: { counter: 3, peer: '7' } },
  documents: {},
  ...over,
})

/** A frame of the current subscription. */
function frame(over: Partial<Extract<RowServerMessage, { type: 'rows' }>> = {}): RowServerMessage {
  return {
    type: 'rows',
    region,
    generation,
    sub: currentSub(),
    unit: crypto.randomUUID(),
    last: true,
    complete: false,
    upserts: [],
    removals: [],
    ...over,
  }
}

const view = async (id: string) =>
  (await local.db.query<[Record<string, unknown> | undefined]>(memoViewStatement, { id }))[0]

/** Subscribes and completes with `rows`. */
async function completeWith(...rows: RowUpsert[]): Promise<void> {
  sync.start()
  await settle()
  channel.push(frame({ upserts: rows, complete: true }))
  await settle()
}

describe('createRowSync', () => {
  it('applies none of the units a stopped sync had queued, so the newer row its replacement applied stays', async () => {
    await completeWith(memo('mmo_a', 1))

    let release: () => void = () => {}

    void locks.request(
      'rows',
      { mode: 'exclusive' },
      () =>
        new Promise<void>((resolve) => {
          release = resolve
        }),
    )
    // Two older units: the first waits for the lock, the second behind it in the sync's work.
    channel.push(frame({ upserts: [memo('mmo_a', 2)] }))
    channel.push(frame({ upserts: [memo('mmo_a', 3)] }))
    await vi.waitFor(() => {
      expect(locks.queue).toHaveLength(1)
    })

    // The browser replaces the sync; the replacement applies the newest row first.
    sync.stop()
    const replacement = store.applyUnit([memo('mmo_a', 4)], [])

    release()
    expect((await replacement).isOk()).toBe(true)
    await settle()

    expect((await done(store.inventory())).find(({ id }) => id === 'mmo_a')).toMatchObject({
      version: 4,
    })
  })

  it("commits nothing of a stopped sync's unit that held the lock already, so the inventory its replacement listed stays true", async () => {
    await completeWith(memo('mmo_a', 1))

    let release: () => void = () => {}
    let reading: () => void = () => {}
    const entered = new Promise<void>((resolve) => {
      reading = resolve
    })
    const read = new Promise<void>((resolve) => {
      release = resolve
    })

    // The demotion's unit gets the lock and waits on its read of the row.
    hold = (text) => {
      if (!text.startsWith('-- What this device holds of row')) {
        return undefined
      }

      reading()

      return read
    }
    channel.push(
      frame({
        upserts: [memo('mmo_a', 2, { form: 'plain', stamps: undefined, documents: undefined })],
      }),
    )
    await entered
    hold = undefined

    // The browser replaces the sync; the replacement lists the inventory it subscribes with.
    sync.stop()
    const listing = store.inventory()

    release()
    const listed = (await done(listing)).find(({ id }) => id === 'mmo_a')

    await settle()

    expect(listed).toMatchObject({ version: 1, form: 'writer' })
    expect((await done(store.inventory())).find(({ id }) => id === 'mmo_a')).toEqual(listed)
  })

  it('subscribes with the base as its inventory, and again under a new sub on each channel up', async () => {
    await completeWith(memo('mmo_a', 2))
    await done(
      path.run(
        memoCommands.create,
        { id: 'mmo_new', author: 'idn_ann', body: 'hi' },
        { seed: 's' },
      ),
    )

    channel.to('down')
    channel.to('up')
    await settle()

    const [first, second] = subscribes()

    expect(first?.inventory).toEqual([])
    expect(second?.inventory).toEqual([{ table: 'memo', id: 'mmo_a', version: 2, form: 'writer' }])
    expect(second?.sub).not.toBe(first?.sub)
    expect(second?.generation).toEqual(generation)
  })

  it('clears its rows and subscribes empty when its inventory is past the limit, keeping its outbox', async () => {
    await completeWith(...Array.from({ length: 12 }, (_, at) => memo(`mmo_${at}`, 1)))
    await done(path.run(memoCommands.setTag, { id: 'mmo_0', tag: 'mine' }))

    channel.to('down')
    channel.to('up')
    await settle()

    expect(subscribes().at(-1)?.inventory).toEqual([])
    expect(await view('mmo_1')).toBeUndefined()
    expect(await done(sync.unsent())).toBe(1)
  })

  it('drops the frames of a subscription it no longer holds, at their commit', async () => {
    await completeWith()
    channel.push(frame({ sub: 'an-old-sub', upserts: [memo('mmo_x', 1)] }))
    channel.push(
      frame({ generation: { ...generation, id: 'mbr_before' }, upserts: [memo('mmo_y', 1)] }),
    )
    await settle()

    expect(await view('mmo_x')).toBeUndefined()
    expect(await view('mmo_y')).toBeUndefined()
  })

  it('applies a unit of several frames only once its last arrived, and nothing of it when the channel drops first', async () => {
    await completeWith(memo('mmo_a', 1), memo('mmo_b', 1))

    const unit = 'form-change'
    const plain = (id: string): RowUpsert => ({
      ...memo(id, 1),
      form: 'plain',
      stamps: undefined,
      documents: undefined,
    })

    channel.push(frame({ unit, last: false, upserts: [plain('mmo_a')] }))
    await settle()
    expect((await view('mmo_a'))?.['row_stamps']).toBeDefined()

    channel.to('down')
    channel.to('up')
    await settle()
    channel.push(frame({ unit, last: true, upserts: [plain('mmo_b')] }))
    await settle()
    expect((await view('mmo_a'))?.['row_stamps']).toBeDefined()

    const whole = 'whole-unit'

    channel.push(frame({ unit: whole, last: false, upserts: [plain('mmo_a')] }))
    channel.push(frame({ unit: whole, last: true, upserts: [plain('mmo_b')] }))
    await settle()
    expect((await view('mmo_a'))?.['row_stamps']).toBeUndefined()
    expect((await view('mmo_b'))?.['row_stamps']).toBeUndefined()
  })

  it('replays its outbox only after complete, one command in flight per row, the next once the first is answered', async () => {
    sync.start()
    await settle()
    channel.push(frame({ upserts: [memo('mmo_a', 1)] }))
    await settle()
    await done(path.run(memoCommands.setTag, { id: 'mmo_a', tag: 'one' }))
    await done(path.run(memoCommands.setTag, { id: 'mmo_a', tag: 'two' }))
    sync.drain()
    await settle()

    expect(commands()).toEqual([])

    channel.push(frame({ complete: true }))
    await settle()

    expect(commands().map(({ sets }) => sets[0]?.value)).toEqual(['one'])

    const first = commands()[0]

    channel.push({
      type: 'row-ack',
      region,
      generation,
      sub: currentSub(),
      cid: first?.cid ?? '',
      outcome: 'written',
    })
    await settle()

    expect(commands().map(({ sets }) => sets[0]?.value)).toEqual(['one', 'two'])
    expect(await done(sync.unsent())).toBe(1)
  })

  it('drops a refused command and every later one of its row, puts the view back to the base, and tells it once', async () => {
    await completeWith(memo('mmo_a', 1), memo('mmo_b', 1))
    await done(path.run(memoCommands.setTag, { id: 'mmo_a', tag: 'one' }))
    await done(path.run(memoCommands.setTag, { id: 'mmo_a', tag: 'two' }))
    await done(path.run(memoCommands.setTag, { id: 'mmo_b', tag: 'other' }))
    sync.drain()
    await settle()

    const first = commands().find(({ id }) => id === 'mmo_a')

    channel.push({
      type: 'row-refused',
      region,
      generation,
      sub: currentSub(),
      cid: first?.cid ?? '',
      reason: 'forbidden',
    })
    await settle()

    expect(refusals).toHaveLength(1)
    expect(refusals[0]?.reason).toBe('forbidden')
    expect(refusals[0]?.entries).toHaveLength(2)
    expect(await view('mmo_a')).toMatchObject({ tag: 'draft' })
    expect(await view('mmo_b')).toMatchObject({ tag: 'other' })
    expect(await done(sync.unsent())).toBe(1)

    // An answer for a dropped command is ignored.
    channel.push({
      type: 'row-ack',
      region,
      generation,
      sub: currentSub(),
      cid: first?.cid ?? '',
      outcome: 'written',
    })
    await settle()
    expect(await done(sync.unsent())).toBe(1)
  })

  it('frees the slot of a command refused not-subscribed and sends it again after the next complete', async () => {
    await completeWith(memo('mmo_a', 1))
    await done(path.run(memoCommands.setTag, { id: 'mmo_a', tag: 'one' }))
    sync.drain()
    await settle()

    const sent = commands()[0]

    channel.push({
      type: 'row-refused',
      region,
      generation,
      sub: currentSub(),
      cid: sent?.cid ?? '',
      reason: 'not-subscribed',
    })
    await settle()

    expect(refusals).toEqual([])
    expect(commands()).toHaveLength(1)

    channel.push(frame({ complete: true }))
    await settle()

    expect(commands().map(({ cid }) => cid)).toEqual([sent?.cid, sent?.cid])
  })

  it('on its subscription ended (not-subscribed, no command) drops an unfinished unit, retires its slots, subscribes again, and replays after complete', async () => {
    await completeWith(memo('mmo_a', 1))
    await done(path.run(memoCommands.setTag, { id: 'mmo_a', tag: 'one' }))
    sync.drain()
    await settle()

    const before = currentSub()
    const sent = commands()[0]

    channel.push(
      frame({ unit: 'unfinished', last: false, removals: [{ table: 'memo', id: 'mmo_a' }] }),
    )
    channel.push({ type: 'row-refused', region, generation, sub: before, reason: 'not-subscribed' })
    await settle()

    expect(currentSub()).not.toBe(before)
    expect(subscribes().at(-1)?.inventory).toEqual([
      { table: 'memo', id: 'mmo_a', version: 1, form: 'writer' },
    ])
    expect(await view('mmo_a')).toBeDefined()

    // The old sub's answer never comes; the command goes again under the new one once it completed.
    channel.push(frame({ complete: true }))
    await settle()

    expect(commands().map(({ cid, sub }) => [cid, sub])).toEqual([
      [sent?.cid, before],
      [sent?.cid, currentSub()],
    ])

    channel.push({
      type: 'row-ack',
      region,
      generation,
      sub: currentSub(),
      cid: sent?.cid ?? '',
      outcome: 'written',
    })
    await settle()
    expect(await done(sync.unsent())).toBe(0)
  })

  it('after the gateway closed its connection sends nothing and asks for no reconnect of its own until the channel is up, then replays once', async () => {
    await completeWith()
    await done(
      path.run(
        memoCommands.create,
        { id: 'mmo_new', author: 'idn_ann', body: 'hi' },
        { seed: 's' },
      ),
    )
    sync.drain()
    await settle()

    const [inFlight] = commands()
    const attempts = channel.state.attempts

    // The gateway failed to write it and closed the connection: the transport takes it from here.
    channel.to('down')
    await settle()
    sync.drain()
    await settle()

    expect(channel.state.attempts).toBe(attempts)
    expect(channel.state.reconnects).toBe(0)

    channel.to('up')
    await settle()
    channel.push(frame({ complete: true }))
    await settle()

    expect(subscribes()).toHaveLength(2)
    expect(commands()).toHaveLength(2)
    expect(commands()[1]).toMatchObject({ cid: inFlight?.cid, sub: currentSub() })
  })

  it('takes a delete answered unknown-row as done: closed, and nothing told', async () => {
    await completeWith(memo('mmo_a', 1))
    await done(path.run(memoCommands.remove, { id: 'mmo_a' }))
    sync.drain()
    await settle()

    const sent = commands()[0]

    channel.push({
      type: 'row-refused',
      region,
      generation,
      sub: currentSub(),
      cid: sent?.cid ?? '',
      reason: 'unknown-row',
    })
    await settle()

    expect(sent?.op).toBe('delete')
    expect(await done(sync.unsent())).toBe(0)
    expect(refusals).toEqual([])
  })

  it('stops when its subscribe is refused forbidden, and sends neither a subscribe nor a command again', async () => {
    await done(store.applyUnit([memo('mmo_a', 1)], []))
    await done(path.run(memoCommands.setTag, { id: 'mmo_a', tag: 'one' }))
    sync.start()
    await settle()
    channel.push({
      type: 'row-refused',
      region,
      generation,
      sub: currentSub(),
      reason: 'forbidden',
    })
    await settle()

    channel.to('down')
    channel.to('up')
    sync.drain()
    await settle()

    expect(subscribes()).toHaveLength(1)
    expect(commands()).toEqual([])
  })

  it('has the connection made again when it cannot apply a frame', async () => {
    await completeWith()
    channel.push(
      frame({ upserts: [memo('mmo_bad', 1, { values: { author: 'member:idn_ann', body: '' } })] }),
    )
    await settle()

    expect(channel.state.reconnects).toBe(1)
  })

  it('reports settled once complete with an empty outbox', async () => {
    sync.start()
    await settle()

    const waiting = sync.settled(1000)

    channel.push(frame({ complete: true }))

    expect(await waiting).toBe(true)
    expect(await sync.settled(10)).toBe(true)

    await done(
      path.run(
        memoCommands.create,
        { id: 'mmo_new', author: 'idn_ann', body: 'hi' },
        { seed: 's' },
      ),
    )
    expect(await sync.settled(50)).toBe(false)
  })
})
