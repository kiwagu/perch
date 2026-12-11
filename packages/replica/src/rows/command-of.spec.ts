import { LoroDoc } from 'loro-crdt'
import { describe, expect, it } from 'vitest'

import { memoCommands, memoSchema } from '../__fixtures__/row-memo'

import { toRowCommand } from './command-of'
import { fieldText } from './field-document'
import type { BaseRow, LocalRow, OutboxEntry } from './row-local-store.port'

const peers = { stamp: '41', documentOf: () => '42' }

/** A body document holding `text`, written by peer 7, as its snapshot. */
function bodyDocument(text: string): Uint8Array {
  const doc = new LoroDoc()

  doc.setPeerId(7)
  fieldText(doc).insert(0, text)
  doc.commit()

  return doc.export({ mode: 'snapshot' })
}

const base: BaseRow = {
  table: 'memo',
  id: 'mmo_a',
  version: 2,
  form: 'writer',
  values: { author: 'member:idn_ann', body: 'hello', tag: 'draft' },
  stamps: { author: { counter: 1, peer: '7' }, tag: { counter: 4, peer: '7' } },
  documents: { body: bodyDocument('hello') },
}

const pendingTag: OutboxEntry = {
  cid: 'cmd-pending',
  table: 'memo',
  id: 'mmo_a',
  op: 'update',
  sets: [{ field: 'tag', value: 'later', stamp: { counter: 6, peer: '41' } }],
  documents: [],
}

const existing: LocalRow = { base, pending: [pendingTag] }
const absent: LocalRow = { base: undefined, pending: [] }

/** The text a body document holds once `entry`'s update was imported into `from`. */
function textAfter(from: Uint8Array | undefined, entry: OutboxEntry): string {
  const doc = from === undefined ? new LoroDoc() : LoroDoc.fromSnapshot(from)

  for (const { update } of entry.documents) {
    doc.import(update)
  }

  return fieldText(doc).toString()
}

describe('toRowCommand', () => {
  it("turns a create into the author's stamped set and the body's document, keeping its seed", () => {
    const entry = toRowCommand({
      command: memoCommands.create,
      params: { id: 'mmo_new', author: 'idn_ann', body: 'hello' },
      meta: { seed: 'seed-1' },
      schema: memoSchema,
      local: absent,
      peers,
    })._unsafeUnwrap()

    expect(entry).toMatchObject({
      table: 'memo',
      id: 'mmo_new',
      op: 'create',
      seed: 'seed-1',
      sets: [{ field: 'author', value: 'member:idn_ann', stamp: { counter: 1, peer: '41' } }],
    })
    expect(entry.documents.map(({ field }) => field)).toEqual(['body'])
    expect(entry.documents[0]?.base).toEqual(new LoroDoc().version().encode())
    expect(textAfter(undefined, entry)).toBe('hello')
  })

  it('refuses a create without a seed', () => {
    const refused = toRowCommand({
      command: memoCommands.create,
      params: { id: 'mmo_new', author: 'idn_ann', body: 'hello' },
      meta: {},
      schema: memoSchema,
      local: absent,
      peers,
    })

    expect(refused._unsafeUnwrapErr().code).toBe('data:WRITE_REJECTED')
  })

  it('stamps a set one past the stamps the base and the pending commands hold, and an unset as a set to none', () => {
    const set = toRowCommand({
      command: memoCommands.setTag,
      params: { id: 'mmo_a', tag: 'final' },
      meta: {},
      schema: memoSchema,
      local: existing,
      peers,
    })._unsafeUnwrap()
    const cleared = toRowCommand({
      command: memoCommands.clearTag,
      params: { id: 'mmo_a' },
      meta: {},
      schema: memoSchema,
      local: { base, pending: [] },
      peers,
    })._unsafeUnwrap()

    expect(set).toMatchObject({
      op: 'update',
      sets: [{ field: 'tag', value: 'final', stamp: { counter: 7, peer: '41' } }],
      documents: [],
    })
    expect(cleared.sets).toEqual([{ field: 'tag', value: null, stamp: { counter: 5, peer: '41' } }])
  })

  it("turns a body update into an update of the body's document, built on the local document's version", () => {
    const entry = toRowCommand({
      command: memoCommands.updateBody,
      params: { id: 'mmo_a', body: 'hello, world' },
      meta: {},
      schema: memoSchema,
      local: { base, pending: [] },
      peers,
    })._unsafeUnwrap()

    expect(entry.sets).toEqual([])
    expect(entry.documents[0]?.base).toEqual(
      LoroDoc.fromSnapshot(base.documents?.['body'] ?? new Uint8Array())
        .version()
        .encode(),
    )
    expect(textAfter(base.documents?.['body'], entry)).toBe('hello, world')
  })

  it("refuses an update of a row still held in the reader's form, which has no document to build it on", () => {
    // A member promoted to admin edits another's note before the writer's form of it arrived.
    const plain: BaseRow = {
      table: 'memo',
      id: 'mmo_a',
      version: 2,
      form: 'plain',
      values: base.values,
    }
    const edit = toRowCommand({
      command: memoCommands.updateBody,
      params: { id: 'mmo_a', body: 'hello, world' },
      meta: {},
      schema: memoSchema,
      local: { base: plain, pending: [] },
      peers,
    })

    expect(edit._unsafeUnwrapErr()).toMatchObject({
      code: 'data:WRITE_REJECTED',
      message: expect.stringContaining("writer's form") as unknown,
    })
  })

  it('turns a delete into a delete with nothing else', () => {
    const entry = toRowCommand({
      command: memoCommands.remove,
      params: { id: 'mmo_a' },
      meta: {},
      schema: memoSchema,
      local: existing,
      peers,
    })._unsafeUnwrap()

    expect(entry).toMatchObject({ op: 'delete', id: 'mmo_a', sets: [], documents: [] })
  })

  it('refuses a command over two rows, and a change of a row it does not hold', () => {
    const two = toRowCommand({
      command: memoCommands.tagTwo,
      params: { id: 'mmo_a', other: 'mmo_b', tag: 'x' },
      meta: {},
      schema: memoSchema,
      local: existing,
      peers,
    })
    const unknown = toRowCommand({
      command: memoCommands.setTag,
      params: { id: 'mmo_z', tag: 'x' },
      meta: {},
      schema: memoSchema,
      local: absent,
      peers,
    })

    expect(two._unsafeUnwrapErr().code).toBe('data:WRITE_REJECTED')
    expect(unknown._unsafeUnwrapErr().code).toBe('data:WRITE_REJECTED')
  })
})
