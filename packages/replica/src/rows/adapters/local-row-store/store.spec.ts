import { LoroDoc } from 'loro-crdt'
import type { ResultAsync } from 'neverthrow'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { type DataError, fromDriverValue, type LocalDb } from '@workspace/data'
import { interceptQueries, openTestDb, readSchema } from '@workspace/data/testing'

import memoTable from '../../../__fixtures__/memo.surql'
import memoBaseStatement from '../../../__fixtures__/memo-base.surql'
import memoViewStatement from '../../../__fixtures__/memo-view.surql'
import { memoCommands, memoSchema } from '../../../__fixtures__/row-memo'
import { FakeLocks } from '../../../testing'
import { fieldText } from '../../field-document'
import type { RowUpsert } from '../../messages'
import { RowWritePath } from '../../row-write-path'

import { LocalRowStore } from './store'

let local: LocalDb
let store: LocalRowStore
let path: RowWritePath

beforeEach(async () => {
  local = (
    await openTestDb({ database: 'tenant', schema: `${readSchema('tenant')}\n${memoTable}` })
  )._unsafeUnwrap()
  store = new LocalRowStore({ local, schema: memoSchema, locks: new FakeLocks(), lockName: 'rows' })
  path = new RowWritePath({
    store,
    schema: memoSchema,
    peers: { stamp: '41', documentOf: () => '42' },
  })
})

afterEach(async () => {
  await local.close()
})

/** A body document holding `text`, written by peer 7. */
function bodyDocument(text: string): Uint8Array<ArrayBuffer> {
  const doc = new LoroDoc()

  doc.setPeerId(7)
  fieldText(doc).insert(0, text)
  doc.commit()

  return Uint8Array.from(doc.export({ mode: 'snapshot' }))
}

const values = {
  author: 'member:idn_ann',
  body: 'hello',
  tag: 'draft',
  created_at: '2026-01-01T00:00:00.000Z',
}

/** Ann's memo `id` as the server sends it to a writer. */
function writer(id: string, version: number, over: Partial<RowUpsert> = {}): RowUpsert {
  return {
    table: 'memo',
    id,
    version,
    form: 'writer',
    values,
    stamps: { author: { counter: 1, peer: '7' }, tag: { counter: 3, peer: '7' } },
    documents: { body: bodyDocument('hello') },
    ...over,
  }
}

/** Ann's memo `id` as the server sends it to a reader. */
const reader = (id: string, version: number): RowUpsert => ({
  table: 'memo',
  id,
  version,
  form: 'plain',
  values,
})

const view = async (id: string) =>
  (await local.db.query<[Record<string, unknown> | undefined]>(memoViewStatement, { id }))[0]

const base = async (id: string) =>
  (await local.db.query<[Record<string, unknown> | undefined]>(memoBaseStatement, { id }))[0]

const cidsOf = async () => (await store.outbox())._unsafeUnwrap().map(({ cid }) => cid)

/** Waits for `pending` and answers its value; a failure fails the spec. */
const done = async <T>(pending: ResultAsync<T, DataError>): Promise<T> =>
  (await pending)._unsafeUnwrap()

describe('LocalRowStore', () => {
  it('applies nothing of a unit whose subscription was retired before the lock let it in', async () => {
    expect((await store.applyUnit([writer('mmo_a', 1)], [], () => false))._unsafeUnwrap()).toEqual(
      [],
    )
    expect(await base('mmo_a')).toBe(undefined)
    expect(await view('mmo_a')).toBe(undefined)
  })

  it('takes an upsert as the base and rebuilds the view with the pending commands on top, per field the greater stamp', async () => {
    expect((await store.applyUnit([writer('mmo_a', 1)], [])).isOk()).toBe(true)
    expect((await path.run(memoCommands.setTag, { id: 'mmo_a', tag: 'mine' })).isOk()).toBe(true)

    const pending = await cidsOf()
    const newer = writer('mmo_a', 2, {
      values: { ...values, body: 'hello there', tag: 'theirs' },
      documents: { body: bodyDocument('hello there') },
    })

    // The server's newer row: another body, its tag stamped below the pending set.
    expect((await store.applyUnit([newer], [])).isOk()).toBe(true)

    expect(await view('mmo_a')).toMatchObject({ body: 'hello there', tag: 'mine', row_version: 2 })
    expect(await base('mmo_a')).toMatchObject({ version: 2, values: { tag: 'theirs' } })
    expect(await cidsOf()).toEqual(pending)
  })

  it("installs the canonical row on the upsert confirming a create: the server's created_at, a later pending edit kept", async () => {
    const created = await path.run(
      memoCommands.create,
      { id: 'mmo_new', author: 'idn_ann', body: 'hello' },
      { seed: 'seed-1' },
    )

    expect(created.isOk()).toBe(true)
    expect(await view('mmo_new')).toMatchObject({ body: 'hello', row_version: 0 })
    expect((await path.run(memoCommands.setTag, { id: 'mmo_new', tag: 'later' })).isOk()).toBe(true)

    const [create] = (await store.outbox())._unsafeUnwrap()
    const doc = new LoroDoc()

    for (const { update } of create?.documents ?? []) {
      doc.import(update)
    }

    const confirmed = writer('mmo_new', 1, {
      values: { author: 'member:idn_ann', body: 'hello', created_at: '2026-01-01T00:00:00.000Z' },
      stamps: { author: { counter: 1, peer: '41' } },
      documents: { body: Uint8Array.from(doc.export({ mode: 'snapshot' })) },
    })

    expect((await store.applyUnit([confirmed], [])).isOk()).toBe(true)

    const shown = await view('mmo_new')

    expect(shown).toMatchObject({ body: 'hello', tag: 'later', row_version: 1 })
    expect(fromDriverValue(shown?.['created_at'])).toEqual(new Date('2026-01-01T00:00:00.000Z'))
    expect(await cidsOf()).toHaveLength(2)
  })

  it('drops a removed row with its pending commands, and answers the commands it dropped', async () => {
    await done(store.applyUnit([writer('mmo_a', 1)], []))
    await done(path.run(memoCommands.setTag, { id: 'mmo_a', tag: 'mine' }))

    const dropped = (await store.applyUnit([], [{ table: 'memo', id: 'mmo_a' }]))._unsafeUnwrap()

    expect(dropped.map(({ sets }) => sets[0]?.value)).toEqual(['mine'])
    expect(await view('mmo_a')).toBeUndefined()
    expect(await base('mmo_a')).toBeUndefined()
    expect(await cidsOf()).toEqual([])
  })

  it('downgrades a row: its pending commands go, and its view and base keep neither stamps nor documents', async () => {
    await done(store.applyUnit([writer('mmo_a', 1)], []))
    await done(path.run(memoCommands.setTag, { id: 'mmo_a', tag: 'mine' }))

    const dropped = (await store.applyUnit([reader('mmo_a', 1)], []))._unsafeUnwrap()

    expect(dropped).toHaveLength(1)
    expect(await cidsOf()).toEqual([])
    expect(await view('mmo_a')).toMatchObject({ tag: 'draft' })
    expect((await view('mmo_a'))?.['row_stamps']).toBeUndefined()
    expect((await view('mmo_a'))?.['body_doc']).toBeUndefined()
    expect(await base('mmo_a')).toMatchObject({ form: 'plain' })
    expect((await base('mmo_a'))?.['stamps']).toBeUndefined()

    await done(store.applyUnit([writer('mmo_b', 1)], []))
    await done(path.run(memoCommands.setTag, { id: 'mmo_b', tag: 'mine' }))
    expect((await store.downgrade('memo', 'mmo_b'))._unsafeUnwrap()).toHaveLength(1)
    expect((await view('mmo_b'))?.['body_doc']).toBeUndefined()
    expect((await base('mmo_b'))?.['form']).toBe('plain')
  })

  it('lists the base in the inventory: a pending create is absent, a pending delete still listed', async () => {
    await done(store.applyUnit([writer('mmo_a', 1)], []))
    await done(
      path.run(
        memoCommands.create,
        { id: 'mmo_new', author: 'idn_ann', body: 'hi' },
        { seed: 's' },
      ),
    )
    await done(path.run(memoCommands.remove, { id: 'mmo_a' }))

    expect(await view('mmo_a')).toBeUndefined()
    expect((await store.inventory())._unsafeUnwrap()).toEqual([
      { table: 'memo', id: 'mmo_a', version: 1, form: 'writer' },
    ])
  })

  it("lists the inventory only once another tab's change in flight has committed", async () => {
    await done(store.applyUnit([writer('mmo_a', 1)], []))

    let release: () => void = () => {}
    let committing: () => void = () => {}
    const entered = new Promise<void>((resolve) => {
      committing = resolve
    })
    const commit = new Promise<void>((resolve) => {
      release = resolve
    })
    const locks = new FakeLocks()
    const tab = (hold: (text: string) => Promise<void> | undefined) =>
      new LocalRowStore({
        local: interceptQueries(local, hold),
        schema: memoSchema,
        locks,
        lockName: 'rows',
      })
    // One tab's demotion holds the lock while its commit is in flight.
    const demoting = tab((text) => {
      if (!text.startsWith('-- One change of this device')) {
        return undefined
      }

      committing()

      return commit
    }).applyUnit([reader('mmo_a', 2)], [])

    await entered

    const listing = tab(() => undefined).inventory()

    release()
    expect((await demoting).isOk()).toBe(true)
    expect(await done(listing)).toEqual([{ table: 'memo', id: 'mmo_a', version: 2, form: 'plain' }])
  })

  it("keeps a reader's row without a document and without a stamp", async () => {
    await done(store.applyUnit([reader('mmo_b', 4)], []))

    expect(await view('mmo_b')).toMatchObject({ body: 'hello', row_version: 4 })
    expect((await view('mmo_b'))?.['row_stamps']).toBeUndefined()
    expect((await view('mmo_b'))?.['body_doc']).toBeUndefined()
  })

  it('closes an answered command, and clears the rows while the outbox stays', async () => {
    await done(store.applyUnit([writer('mmo_a', 1)], []))
    await done(path.run(memoCommands.setTag, { id: 'mmo_a', tag: 'one' }))
    await done(path.run(memoCommands.setTag, { id: 'mmo_a', tag: 'two' }))

    const [first, second] = await cidsOf()

    expect((await store.close(first ?? '')).isOk()).toBe(true)
    expect(await cidsOf()).toEqual([second])

    expect((await store.clearRows()).isOk()).toBe(true)
    expect(await view('mmo_a')).toBeUndefined()
    expect((await store.inventory())._unsafeUnwrap()).toEqual([])
    expect(await cidsOf()).toEqual([second])
  })
})
