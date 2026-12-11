import { afterEach, describe, expect, it, vi } from 'vitest'

import { encodeMessage, serverMessage } from '@workspace/replica/protocol'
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

import { SmokeDevice } from './device'

const region = 'tenant:smoke'
const generation = { at: '2026-12-09T10:00:00.000Z', id: 'mbr_1' }

/** A gateway that keeps the row messages a device sends and lets a spec send it anything. */
function gateway() {
  const received: RowClientMessage[] = []
  let socket: Bun.ServerWebSocket<undefined> | undefined
  const server = Bun.serve({
    port: 0,
    fetch: (request, upgrading) =>
      upgrading.upgrade(request) ? undefined : new Response('not a socket', { status: 400 }),
    websocket: {
      open: (opened) => {
        socket = opened
      },
      message: (_socket, data) => {
        decodeRowMessage(rowClientMessage, String(data)).match(
          (message) => received.push(message),
          () => undefined,
        )
      },
    },
  })

  return {
    url: `ws://127.0.0.1:${server.port}/sync`,
    received,
    send: (text: string) => socket?.send(text),
    stop: () => server.stop(true),
  }
}

const rowText = (message: RowServerMessage) => encodeRowMessage(rowServerMessage, message)

const frame = (unit: string, rest: Partial<RowsFrame> = {}): RowsFrame => ({
  type: 'rows',
  region,
  generation,
  sub: 's1',
  unit,
  last: true,
  complete: false,
  upserts: [],
  removals: [],
  ...rest,
})

const stops: (() => Promise<void>)[] = []

afterEach(async () => {
  await Promise.all(stops.splice(0).map((stop) => stop()))
})

async function connected() {
  const served = gateway()
  const device = await SmokeDevice.open(served.url)

  stops.push(served.stop, async () => device.close())

  return { served, device }
}

describe('SmokeDevice on the rows', () => {
  it('keeps the row messages in an inbox of their own, in order, the region messages untouched', async () => {
    const { served, device } = await connected()

    served.send(rowText(frame('u1')))
    served.send(encodeMessage(serverMessage, { type: 'heads', regions: [], time: 0 }))
    served.send(
      rowText({ type: 'row-ack', region, generation, sub: 's1', cid: 'c1', outcome: 'written' }),
    )

    expect(await device.nextRow('rows')).toEqual(frame('u1'))
    expect((await device.next('heads')).type).toBe('heads')
    expect((await device.nextRow('row-ack')).cid).toBe('c1')
  })

  it('fails a wait on a row message of another type', async () => {
    const { served, device } = await connected()

    served.send(
      rowText({ type: 'row-refused', region, generation, sub: 's1', reason: 'forbidden' }),
    )

    await expect(device.nextRow('rows')).rejects.toThrow('expected rows, received row-refused')
  })

  it('puts the parts of a row message back together, and gathers an answer up to its complete', async () => {
    const { served, device } = await connected()
    const big = frame('u2', {
      upserts: [
        {
          table: 'memo',
          id: 'mmo_a',
          version: 1,
          form: 'plain',
          values: { tag: 'x'.repeat(3000) },
        },
      ],
    })

    served.send(rowText(frame('u1')))

    for (const part of splitParts(
      new TextEncoder().encode(rowText(big)),
      { region, unit: 'p1', sub: 's1', generation },
      2048,
    )) {
      served.send(rowText(part))
    }

    served.send(rowText(frame('u3', { complete: true })))

    expect((await device.rowsUntilComplete()).map(({ unit }) => unit)).toEqual(['u1', 'u2', 'u3'])
  })

  it('subscribes with an inventory and sends a command under the subscription', async () => {
    const { served, device } = await connected()
    const subscription = device.rowSubscribe(region, generation, [
      { table: 'memo', id: 'mmo_a', version: 2, form: 'writer' },
    ])
    const entry = {
      cid: 'c1',
      table: 'memo',
      id: 'mmo_a',
      op: 'delete' as const,
      sets: [],
      documents: [],
    }

    device.rowCommand(subscription, entry)

    await vi.waitFor(() => expect(served.received).toHaveLength(2))
    expect(served.received).toEqual([
      {
        type: 'rows-subscribe',
        region,
        generation,
        sub: subscription.sub,
        inventory: [{ table: 'memo', id: 'mmo_a', version: 2, form: 'writer' }],
      },
      { type: 'row-command', region, generation, sub: subscription.sub, ...entry },
    ])
  })
})
