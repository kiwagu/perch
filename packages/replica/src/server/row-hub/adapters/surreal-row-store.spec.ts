import { LoroDoc } from 'loro-crdt'
import { errAsync } from 'neverthrow'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { dataError, type LocalDb } from '@workspace/data'
import { openTestDb, readSchema } from '@workspace/data/testing'

import memoTable from '../../../__fixtures__/memo.surql'
import { memoSchema } from '../../../__fixtures__/row-memo'
import versionedMemoTable from '../../../__fixtures__/versioned-memo.surql'
import type { RegionRef } from '../../../region-doc'
import type { ReplicaSchema } from '../../../schema'
import { singleDatabase } from '../../region-databases'
import { SERVER_PEER } from '../../server-peer'
import type { RowWrite } from '../row-store.port'

import { SurrealRowStore } from './surreal-row-store'

const acme: RegionRef = { kind: 'tenant', id: 'tenant:acme' }

let local: LocalDb
let store: SurrealRowStore

beforeEach(async () => {
  local = (
    await openTestDb({ database: 'tenant', schema: `${readSchema('tenant')}\n${memoTable}` })
  )._unsafeUnwrap()
  store = new SurrealRowStore({ databases: singleDatabase(local), schema: memoSchema })
})

afterEach(async () => {
  await local.close()
})

/** The body document of a memo holding `text`, as a writer's device sends it merged. */
function bodyDocument(text: string): Uint8Array {
  const doc = new LoroDoc()

  doc.setPeerId(7)
  doc.getText('text').insert(0, text)
  doc.commit()

  return doc.export({ mode: 'snapshot' })
}

/** Ann's create of memo `id` with `body`, its sets stamped by peer 7. */
function annCreates(id: string, body: string, peers: readonly string[] = ['7']): RowWrite {
  return {
    table: 'memo',
    id,
    identity: 'idn_ann',
    create: true,
    values: { author: 'member:idn_ann', body },
    stamps: { author: { counter: 1, peer: '7' } },
    documents: { body: bodyDocument(body) },
    peers,
  }
}

describe('SurrealRowStore', () => {
  it('creates a row with its values, stamps, document and version 1 in one write, filling the defaults the create leaves unset', async () => {
    const written = (await store.write(acme, annCreates('mmo_a', 'hello')))._unsafeUnwrap()
    const read = (await store.row(acme, 'memo', 'mmo_a'))._unsafeUnwrap()

    expect(written).toEqual(read)
    expect(read).toMatchObject({
      table: 'memo',
      id: 'mmo_a',
      version: 1,
      values: { author: 'member:idn_ann', body: 'hello' },
      stamps: { author: { counter: 1, peer: '7' } },
    })
    expect(read?.values['created_at']).toEqual(expect.stringMatching(/^\d{4}-\d\d-\d\dT/))
    expect(read?.documents['body']).toEqual(bodyDocument('hello'))
  })

  it('answers a write with the row as its own transaction left it, reading nothing after the commit', async () => {
    const afterCommit = vi
      .spyOn(store, 'row')
      .mockReturnValue(errAsync(dataError('data:QUERY_FAILED', 'the database went away')))
    const written = (await store.write(acme, annCreates('mmo_a', 'hello')))._unsafeUnwrap()

    afterCommit.mockRestore()
    expect(written).toEqual((await store.row(acme, 'memo', 'mmo_a'))._unsafeUnwrap())
    expect(written).toMatchObject({ id: 'mmo_a', version: 1, values: { body: 'hello' } })
  })

  it('updates a row with its sets and document and moves its version one past the stored one', async () => {
    expect((await store.write(acme, annCreates('mmo_a', 'hello'))).isOk()).toBe(true)

    const updated = (
      await store.write(acme, {
        table: 'memo',
        id: 'mmo_a',
        identity: 'idn_ann',
        create: false,
        values: { body: 'hello there', tag: 'draft' },
        stamps: { author: { counter: 1, peer: '7' }, tag: { counter: 2, peer: '7' } },
        documents: { body: bodyDocument('hello there') },
        peers: ['7'],
      })
    )._unsafeUnwrap()

    expect(updated).toMatchObject({
      version: 2,
      values: { author: 'member:idn_ann', body: 'hello there', tag: 'draft' },
      stamps: { author: { counter: 1, peer: '7' }, tag: { counter: 2, peer: '7' } },
    })
  })

  it('moves the version in the column the metadata names: 1 on a create, one past the stored one on an update', async () => {
    const memo = memoSchema['memo'] ?? expect.unreachable('memo')
    const rows = memo.rows ?? expect.unreachable('the rows of memo')
    const schema: ReplicaSchema = {
      versioned_memo: { ...memo, rows: { ...rows, version: 'revision' } },
    }
    const versioned = (
      await openTestDb({
        database: 'tenant',
        schema: `${readSchema('tenant')}\n${versionedMemoTable}`,
      })
    )._unsafeUnwrap()
    const writes = new SurrealRowStore({ databases: singleDatabase(versioned), schema })
    const create: RowWrite = { ...annCreates('mmo_a', 'hello'), table: 'versioned_memo' }

    try {
      expect((await writes.write(acme, create))._unsafeUnwrap()).toMatchObject({ version: 1 })
      expect(
        (
          await writes.write(acme, { ...create, create: false, values: { body: 'hello there' } })
        )._unsafeUnwrap(),
      ).toMatchObject({ version: 2, values: { body: 'hello there' } })
    } finally {
      await versioned.close()
    }
  })

  it("writes nothing when the table refuses the merged row, its peers' binding included", async () => {
    expect((await store.write(acme, annCreates('mmo_a', '', ['8']))).isErr()).toBe(true)
    expect((await store.row(acme, 'memo', 'mmo_a'))._unsafeUnwrap()).toBeUndefined()

    // Peer 8 was not bound to Ann: Bob may write as it.
    const bobs = { ...annCreates('mmo_b', 'hi', ['8']), identity: 'idn_bob' }

    expect((await store.write(acme, bobs)).isOk()).toBe(true)
  })

  it('refuses a write under a peer bound to another identity in the region, writing nothing', async () => {
    expect((await store.write(acme, annCreates('mmo_a', 'hello', ['7']))).isOk()).toBe(true)

    const bobs = { ...annCreates('mmo_b', 'hi', ['7']), identity: 'idn_bob' }

    expect((await store.write(acme, bobs)).isErr()).toBe(true)
    expect((await store.row(acme, 'memo', 'mmo_b'))._unsafeUnwrap()).toBeUndefined()
  })

  it("refuses a write under the server's own peer", async () => {
    expect((await store.write(acme, annCreates('mmo_a', 'hello', [SERVER_PEER]))).isErr()).toBe(
      true,
    )
    expect((await store.row(acme, 'memo', 'mmo_a'))._unsafeUnwrap()).toBeUndefined()
  })

  it('refuses an update of a row that is not there', async () => {
    const update = { ...annCreates('mmo_a', 'hello'), create: false }

    expect((await store.write(acme, update)).isErr()).toBe(true)
    expect((await store.row(acme, 'memo', 'mmo_a'))._unsafeUnwrap()).toBeUndefined()
  })

  it('removes a row and leaves its tombstone in its place', async () => {
    expect((await store.write(acme, annCreates('mmo_a', 'hello'))).isOk()).toBe(true)
    expect((await store.write(acme, annCreates('mmo_b', 'hi'))).isOk()).toBe(true)

    expect((await store.remove(acme, 'memo', 'mmo_a')).isOk()).toBe(true)
    expect((await store.row(acme, 'memo', 'mmo_a'))._unsafeUnwrap()).toBeUndefined()
    expect((await store.tombstoned(acme, 'memo', 'mmo_a'))._unsafeUnwrap()).toBe(true)
    expect((await store.tombstoned(acme, 'memo', 'mmo_b'))._unsafeUnwrap()).toBe(false)
    expect(
      (await store.rows(acme, 'memo'))._unsafeUnwrap().map(({ id, version }) => [id, version]),
    ).toEqual([['mmo_b', 1]])
  })
})
