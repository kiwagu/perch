import { describe, expect, it } from 'vitest'

import { clientMessage, decodeMessage, encodeMessage, serverMessage } from '../protocol'

import {
  decodeRowMessage,
  encodeRowMessage,
  type RowClientMessage,
  type RowServerMessage,
  rowClientMessage,
  rowServerMessage,
} from './messages'

const envelope = {
  region: 'tenant:acme',
  generation: { at: '2026-12-09T10:00:00.123456789Z', id: 'mbr_ann_acme' },
  sub: 'sub-1',
}

const bytes = Uint8Array.from([0, 1, 2, 250, 255])

const clientMessages: RowClientMessage[] = [
  {
    type: 'rows-subscribe',
    ...envelope,
    inventory: [
      { table: 'memo', id: 'mmo_a', version: 3, form: 'writer' },
      { table: 'memo', id: 'mmo_b', version: 1, form: 'plain' },
    ],
  },
  {
    type: 'row-command',
    ...envelope,
    cid: 'cmd-1',
    table: 'memo',
    op: 'create',
    id: 'mmo_c',
    seed: 'seed-1',
    sets: [{ field: 'author', value: 'identity:ann', stamp: { counter: 1, peer: '42' } }],
    documents: [{ field: 'body', update: bytes, base: new Uint8Array() }],
  },
  {
    type: 'row-command',
    ...envelope,
    cid: 'cmd-2',
    table: 'memo',
    op: 'delete',
    id: 'mmo_c',
    sets: [],
    documents: [],
  },
  { type: 'row-part', ...envelope, unit: 'unit-1', index: 0, count: 2, bytes },
]

const serverMessages: RowServerMessage[] = [
  {
    type: 'rows',
    ...envelope,
    unit: 'unit-1',
    last: true,
    complete: false,
    upserts: [
      {
        table: 'memo',
        id: 'mmo_a',
        version: 4,
        form: 'writer',
        values: { author: 'identity:ann', body: 'hello', tag: null },
        stamps: { author: { counter: 1, peer: '42' } },
        documents: { body: bytes },
      },
      { table: 'memo', id: 'mmo_b', version: 2, form: 'plain', values: { body: 'hi' } },
    ],
    removals: [{ table: 'memo', id: 'mmo_z' }],
  },
  { type: 'row-ack', ...envelope, cid: 'cmd-1', outcome: 'written' },
  { type: 'row-refused', ...envelope, cid: 'cmd-2', reason: 'unknown-row' },
  { type: 'row-refused', ...envelope, reason: 'not-subscribed' },
  { type: 'row-part', ...envelope, unit: 'unit-2', index: 1, count: 2, bytes },
]

describe('the row messages', () => {
  it('round-trips every message a device sends', () => {
    for (const message of clientMessages) {
      expect(
        decodeRowMessage(rowClientMessage, encodeRowMessage(rowClientMessage, message)),
      ).toEqual({ value: message })
    }
  })

  it('round-trips every message the gateway sends', () => {
    for (const message of serverMessages) {
      expect(
        decodeRowMessage(rowServerMessage, encodeRowMessage(rowServerMessage, message)),
      ).toEqual({ value: message })
    }
  })

  it('decodes no region message as a row message, and no row message as a region one', () => {
    const pull = encodeMessage(clientMessage, { type: 'pull', region: 'tenant:acme', vv: bytes })
    const heads = encodeMessage(serverMessage, { type: 'heads', regions: [], time: 1 })

    expect(decodeRowMessage(rowClientMessage, pull).isErr()).toBe(true)
    expect(decodeRowMessage(rowServerMessage, heads).isErr()).toBe(true)

    for (const message of clientMessages) {
      expect(
        decodeMessage(clientMessage, encodeRowMessage(rowClientMessage, message)).isErr(),
      ).toBe(true)
    }

    for (const message of serverMessages) {
      expect(
        decodeMessage(serverMessage, encodeRowMessage(rowServerMessage, message)).isErr(),
      ).toBe(true)
    }
  })

  it('refuses a form, a reason or an outcome it does not know, and text that is not JSON', () => {
    const [subscribe] = clientMessages
    const ack = serverMessages[1]
    const refused = serverMessages[2]

    expect(
      decodeRowMessage(
        rowClientMessage,
        JSON.stringify({
          ...subscribe,
          inventory: [{ table: 'memo', id: 'x', version: 1, form: 'owner' }],
        }),
      ).isErr(),
    ).toBe(true)
    expect(
      decodeRowMessage(rowServerMessage, JSON.stringify({ ...refused, reason: 'gone' })).isErr(),
    ).toBe(true)
    expect(
      decodeRowMessage(rowServerMessage, JSON.stringify({ ...ack, outcome: 'kept' })).isErr(),
    ).toBe(true)
    expect(decodeRowMessage(rowServerMessage, '{').isErr()).toBe(true)
  })
})
