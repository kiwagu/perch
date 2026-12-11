import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  CLOSE,
  clientMessage,
  decodeMessage,
  encodeMessage,
  type ServerMessage,
  serverMessage,
} from '@workspace/replica/protocol'
import {
  decodeRowMessage,
  encodeRowMessage,
  type RowClientMessage,
  type RowServerMessage,
  type RowsFrame,
  rowClientMessage,
  rowServerMessage,
  splitParts,
} from '@workspace/replica/rows'

import { ClosedBeforeWelcome } from './closed-before-welcome'
import { type DeviceHandlers, LoadDevice } from './load-device'
import { RowInventory } from './row-inventory'

const handlers: DeviceHandlers = {
  onUpdates: () => undefined,
  onAck: () => undefined,
  onCompaction: () => undefined,
  onReject: () => undefined,
  onRows: () => undefined,
  onRowAck: () => undefined,
  onRowRefused: () => undefined,
  onError: () => undefined,
  onClose: () => undefined,
}

/** A gateway that takes sockets and never welcomes; `onOpen` may close one. */
function silentGateway(onOpen?: (socket: Bun.ServerWebSocket<undefined>) => void) {
  const seen = { opened: Promise.withResolvers<void>(), closed: Promise.withResolvers<number>() }
  const server = Bun.serve({
    port: 0,
    fetch: (request, upgrading) =>
      upgrading.upgrade(request) ? undefined : new Response('not a socket', { status: 400 }),
    websocket: {
      open: (socket) => {
        seen.opened.resolve()
        onOpen?.(socket)
      },
      message: () => undefined,
      close: (_socket, code) => seen.closed.resolve(code),
    },
  })

  return { url: `ws://127.0.0.1:${server.port}/sync`, seen, stop: () => server.stop(true) }
}

const stops: (() => Promise<void>)[] = []

afterEach(async () => {
  vi.unstubAllGlobals()
  await Promise.all(stops.splice(0).map((stop) => stop()))
})

describe('LoadDevice.open', () => {
  it('rejects with the close code when the socket closes before the welcome', async () => {
    const gateway = silentGateway((socket) => socket.close(CLOSE.revoked, 'revoked'))

    stops.push(gateway.stop)

    const cause = await LoadDevice.open(gateway.url, 'token', handlers, {
      timeoutMs: 30_000,
      device: 'd',
    }).catch((error: unknown) => error)

    expect(cause).toBeInstanceOf(ClosedBeforeWelcome)
    expect(cause instanceof ClosedBeforeWelcome && cause.code).toBe(CLOSE.revoked)
  })

  it('rejects at once when its signal aborts while it waits for the welcome, closing the socket', async () => {
    const gateway = silentGateway()
    const controller = new AbortController()

    stops.push(gateway.stop)

    const opening = LoadDevice.open(gateway.url, 'token', handlers, {
      timeoutMs: 30_000,
      device: 'd',
      signal: controller.signal,
    })

    await gateway.seen.opened.promise
    controller.abort()

    await expect(opening).rejects.toThrow('aborted')
    // The gateway sees its socket close, long before the open's own 30 s timeout.
    expect(await gateway.seen.closed.promise).toBeGreaterThan(0)
  })

  it('opens no socket when its signal is aborted already', async () => {
    const constructed = vi.fn()

    vi.stubGlobal(
      'WebSocket',
      class {
        constructor() {
          constructed()
        }
      },
    )

    await expect(
      LoadDevice.open('ws://127.0.0.1:1/sync', 'token', handlers, {
        timeoutMs: 30_000,
        device: 'd',
        signal: AbortSignal.abort(),
      }),
    ).rejects.toThrow('aborted')
    expect(constructed).not.toHaveBeenCalled()
  })
})

const region = 'tenant:acme'
const generation = { at: '2026-12-09T10:00:00.000Z', id: 'mbr_1' }

const welcome: ServerMessage = {
  type: 'welcome',
  identity: 'idn_1',
  regions: [],
  memberships: [],
  revision: 0,
  roles: [],
  time: 0,
}

/** A gateway that welcomes every hello and keeps the row messages each device sends it. */
function rowGateway() {
  const received: RowClientMessage[] = []
  const sockets: Bun.ServerWebSocket<undefined>[] = []
  const server = Bun.serve({
    port: 0,
    fetch: (request, upgrading) =>
      upgrading.upgrade(request) ? undefined : new Response('not a socket', { status: 400 }),
    websocket: {
      open: (socket) => {
        sockets.push(socket)
      },
      message: (socket, data) => {
        const text = String(data)
        const row = decodeRowMessage(rowClientMessage, text)

        if (row.isOk()) {
          received.push(row.value)
        } else if (decodeMessage(clientMessage, text)._unsafeUnwrap().type === 'hello') {
          socket.send(encodeMessage(serverMessage, welcome))
        }
      },
    },
  })

  return {
    url: `ws://127.0.0.1:${server.port}/sync`,
    received,
    /** Sends `message` to the device that opened last. */
    send: (message: RowServerMessage) =>
      sockets.at(-1)?.send(encodeRowMessage(rowServerMessage, message)),
    /** Sends raw text to the device that opened last. */
    sendText: (text: string) => sockets.at(-1)?.send(text),
    closeLast: () => sockets.at(-1)?.close(4000, 'spec'),
    stop: () => server.stop(true),
  }
}

function rows(sub: string, unit: string, frame: Partial<RowsFrame> = {}): RowsFrame {
  return {
    type: 'rows',
    region,
    generation,
    sub,
    unit,
    last: true,
    complete: false,
    upserts: [],
    removals: [],
    ...frame,
  }
}

const upsert = (id: string, version: number) => ({
  table: 'memo',
  id,
  version,
  form: 'writer' as const,
  values: { tag: `t${version}` },
})

async function openOn(gateway: ReturnType<typeof rowGateway>, on: Partial<DeviceHandlers> = {}) {
  const { device } = await LoadDevice.open(
    gateway.url,
    'token',
    { ...handlers, ...on },
    { timeoutMs: 5000, device: 'd' },
  )

  stops.push(async () => device.close())

  return device
}

describe('LoadDevice on the rows', () => {
  it('subscribes with the inventory it kept and sends a command under that subscription', async () => {
    const gateway = rowGateway()

    stops.push(gateway.stop)

    const inventory = new RowInventory()

    inventory.apply([upsert('mmo_kept', 3)], [])

    const device = await openOn(gateway)
    const subscription = device.rowSubscribe(region, generation, inventory)
    const entry = {
      cid: 'c1',
      table: 'memo',
      id: 'mmo_new',
      op: 'create' as const,
      seed: 's1',
      sets: [{ field: 'tag', value: 'a', stamp: { counter: 0, peer: '1' } }],
      documents: [],
    }

    device.rowCommand(subscription, entry)

    await vi.waitFor(() => expect(gateway.received).toHaveLength(2))
    expect(gateway.received).toEqual([
      {
        type: 'rows-subscribe',
        region,
        generation,
        sub: subscription.sub,
        inventory: [{ table: 'memo', id: 'mmo_kept', version: 3, form: 'writer' }],
      },
      { type: 'row-command', region, generation, sub: subscription.sub, ...entry },
    ])
  })

  it('hands each row message to its handler: a unit once its last frame came, parts put back together', async () => {
    const gateway = rowGateway()

    stops.push(gateway.stop)

    const onRows = vi.fn<DeviceHandlers['onRows']>()
    const onRowAck = vi.fn<DeviceHandlers['onRowAck']>()
    const onRowRefused = vi.fn<DeviceHandlers['onRowRefused']>()
    const device = await openOn(gateway, { onRows, onRowAck, onRowRefused })
    const { sub } = device.rowSubscribe(region, generation, new RowInventory())

    gateway.send(rows(sub, 'u1', { complete: true, upserts: [upsert('mmo_a', 1)] }))
    // A live unit of two frames reaches the handler only with its last frame.
    gateway.send(rows(sub, 'u2', { last: false, upserts: [upsert('mmo_b', 1)] }))
    await vi.waitFor(() => expect(onRows).toHaveBeenCalledTimes(1))
    gateway.send(rows(sub, 'u2', { upserts: [upsert('mmo_c', 1)] }))

    const big = rows(sub, 'u3', {
      upserts: [{ ...upsert('mmo_d', 1), values: { tag: 'x'.repeat(3000) } }],
    })

    for (const part of splitParts(
      new TextEncoder().encode(encodeRowMessage(rowServerMessage, big)),
      { region, unit: 'p1', sub, generation },
      2048,
    )) {
      gateway.send(part)
    }

    gateway.send({ type: 'row-ack', region, generation, sub, cid: 'c1', outcome: 'written' })
    gateway.send({ type: 'row-refused', region, generation, sub, cid: 'c2', reason: 'forbidden' })

    await vi.waitFor(() => expect(onRowRefused).toHaveBeenCalledTimes(1))
    expect(onRows.mock.calls.map(([frame, at, live]) => [frame.unit, typeof at, live])).toEqual([
      ['u1', 'number', false],
      ['u2', 'number', true],
      ['u2', 'number', true],
      ['u3', 'number', true],
    ])
    expect(onRows.mock.calls[3]?.[0]).toEqual(big)
    expect(onRowAck).toHaveBeenCalledWith(
      expect.objectContaining({ cid: 'c1' }),
      expect.any(Number),
    )
    expect(onRowRefused).toHaveBeenCalledWith(expect.objectContaining({ cid: 'c2' }))
  })

  it('keeps its inventory from every applied unit, so a reconnect subscribes with the same one', async () => {
    const gateway = rowGateway()

    stops.push(gateway.stop)

    const inventory = new RowInventory()

    inventory.apply([upsert('mmo_gone', 1)], [])

    const first = await openOn(gateway)
    const { sub } = first.rowSubscribe(region, generation, inventory)

    gateway.send(
      rows(sub, 'u1', {
        complete: true,
        upserts: [upsert('mmo_a', 2), upsert('mmo_b', 1)],
        removals: [{ table: 'memo', id: 'mmo_gone' }],
      }),
    )
    // A unit whose last frame never came is not applied.
    gateway.send(rows(sub, 'u2', { last: false, upserts: [upsert('mmo_half', 1)] }))
    await vi.waitFor(() => expect(inventory.entries()).toHaveLength(2))

    const before = inventory.entries()

    first.close()

    const second = await openOn(gateway)
    const again = second.rowSubscribe(region, generation, inventory)

    await vi.waitFor(() => expect(gateway.received).toHaveLength(2))
    expect(again.sub).not.toBe(sub)
    expect(gateway.received[1]).toEqual(expect.objectContaining({ inventory: before }))
    expect(before).toEqual([
      { table: 'memo', id: 'mmo_a', version: 2, form: 'writer' },
      { table: 'memo', id: 'mmo_b', version: 1, form: 'writer' },
    ])
  })

  it('resolves rowsComplete() on the complete frame', async () => {
    const gateway = rowGateway()

    stops.push(gateway.stop)

    const device = await openOn(gateway)
    const subscription = device.rowSubscribe(region, generation, new RowInventory())

    gateway.send(rows(subscription.sub, 'u1', { upserts: [upsert('mmo_a', 1)] }))
    gateway.send(rows(subscription.sub, 'u2', { complete: true }))

    await expect(subscription.rowsComplete()).resolves.toBeUndefined()
  })

  it('rejects rowsComplete() on a refusal without a cid, never on a command refused', async () => {
    const gateway = rowGateway()

    stops.push(gateway.stop)

    const device = await openOn(gateway)
    const subscription = device.rowSubscribe(region, generation, new RowInventory())
    const { sub } = subscription

    gateway.send({ type: 'row-refused', region, generation, sub, cid: 'c1', reason: 'invalid' })
    gateway.send({ type: 'row-refused', region, generation, sub, reason: 'forbidden' })

    await expect(subscription.rowsComplete()).rejects.toThrow('forbidden')
  })

  it('rejects rowsComplete() on a close and on a problem, and a later socket waits on its own', async () => {
    const gateway = rowGateway()

    stops.push(gateway.stop)

    const first = await openOn(gateway)
    const closed = first.rowSubscribe(region, generation, new RowInventory())

    gateway.closeLast()
    await expect(closed.rowsComplete()).rejects.toThrow('4000')

    const second = await openOn(gateway)
    const troubled = second.rowSubscribe(region, generation, new RowInventory())

    gateway.sendText('not json')
    await expect(troubled.rowsComplete()).rejects.toThrow('protocol')

    const third = await openOn(gateway)
    const completing = third.rowSubscribe(region, generation, new RowInventory())

    gateway.send(rows(completing.sub, 'u1', { complete: true }))
    await expect(completing.rowsComplete()).resolves.toBeUndefined()
  })
})
