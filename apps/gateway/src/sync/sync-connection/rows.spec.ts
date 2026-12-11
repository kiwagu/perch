import { describe, expect, it } from 'vitest'

import {
  decodeRowMessage,
  encodeRowMessage,
  type RowClientMessage,
  type RowCommand,
  type RowServerMessage,
  rowClientMessage,
  rowServerMessage,
  splitParts,
} from '@workspace/replica/rows'

import { DeviceRows } from './rows'

const generation = { at: '2026-12-09T10:00:00Z', id: 'mbr_ann' }

const command = (cid: string, sub = 'sub-1'): RowCommand => ({
  type: 'row-command',
  region: 'tenant:acme',
  generation,
  sub,
  cid,
  table: 'memo',
  op: 'update',
  id: 'mmo_1',
  sets: [{ field: 'tag', value: 'x'.repeat(3000), stamp: { counter: 2, peer: '7' } }],
  documents: [],
})

const ack: RowServerMessage = {
  type: 'row-ack',
  region: 'tenant:acme',
  generation,
  sub: 'sub-1',
  cid: 'cmd-1',
  outcome: 'written',
}

/** The row side over a socket that answers each frame with `answer`, and a hub that records. */
function rowsOver(answer = { bytes: 10 }) {
  const subscribed: RowClientMessage[] = []
  const commanded: RowCommand[] = []
  const forgotten: string[] = []
  const closes: string[] = []
  const texts: string[] = []
  const rows = new DeviceRows(
    {
      subscribe: (_, message) => subscribed.push(message),
      command: (_, message) => commanded.push(message),
      forget: (id) => forgotten.push(id),
    },
    {
      identity: () => 'idn_ann',
      send: (text) => {
        texts.push(text)

        return answer.bytes
      },
      close: (reason) => closes.push(reason),
    },
  )

  return { rows, subscribed, commanded, forgotten, closes, texts, answer }
}

/** `message` in the parts the device sends it in over frames of `frameBytes`. */
function framed(message: RowCommand, frameBytes: number): RowClientMessage[] {
  return splitParts(
    new TextEncoder().encode(encodeRowMessage(rowClientMessage, message)),
    { region: message.region, unit: message.cid, generation: message.generation, sub: message.sub },
    frameBytes,
  )
}

describe('DeviceRows', () => {
  it('hands a subscribe and a command to the hub as itself, the welcomed identity', () => {
    const { rows, subscribed, commanded } = rowsOver()
    const subscribe: RowClientMessage = {
      type: 'rows-subscribe',
      region: 'tenant:acme',
      generation,
      sub: 'sub-1',
      inventory: [],
    }

    expect(rows.serve(subscribe)).toBe(true)
    expect(rows.serve(command('cmd-1'))).toBe(true)
    expect(subscribed).toEqual([subscribe])
    expect(commanded).toEqual([command('cmd-1')])
    expect(rows.identity).toBe('idn_ann')
  })

  it("puts a command's parts back together before the hub takes it, starting over on a part of another subscription", () => {
    const { rows, commanded } = rowsOver()
    const [first, ...rest] = framed(command('cmd-1'), 1100)
    const other = framed(command('cmd-2', 'sub-2'), 1100)

    expect(rest.length).toBeGreaterThan(1)
    expect(first?.type).toBe('row-part')

    for (const part of [first, ...other.slice(0, 1), ...rest]) {
      rows.serve(part ?? expect.unreachable('a part'))
    }

    expect(commanded).toEqual([])

    for (const part of other) {
      rows.serve(part)
    }

    expect(commanded).toEqual([command('cmd-2', 'sub-2')])
  })

  it('answers the socket’s take of each frame: sent, queued behind what it sends, or dropped', () => {
    const { rows, texts, answer } = rowsOver()

    expect(rows.send(ack)).toBe('sent')
    answer.bytes = -1
    expect(rows.send(ack)).toBe('queued')
    answer.bytes = 0
    expect(rows.send(ack)).toBe('dropped')
    expect(texts.map((text) => decodeRowMessage(rowServerMessage, text)._unsafeUnwrap())).toEqual([
      ack,
      ack,
      ack,
    ])
  })

  it('lets the next frame go at once after a frame the socket sent, and after a queued one only once it drained', async () => {
    const { rows, answer } = rowsOver()
    let drained = false

    rows.send(ack)
    await rows.drained()

    answer.bytes = -1
    rows.send(ack)

    const waiting = rows.drained().then(() => {
      drained = true
    })

    await Promise.resolve()
    expect(drained).toBe(false)

    rows.drain()
    await waiting
    expect(drained).toBe(true)
  })

  it('closes the connection when the hub ends it, and has the hub forget it once closed', () => {
    const { rows, closes, forgotten } = rowsOver()

    rows.close('stalled')
    rows.closed()

    expect(closes).toEqual(['stalled'])
    expect(forgotten).toEqual([rows.id])
  })
})
