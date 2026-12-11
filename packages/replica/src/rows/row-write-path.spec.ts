import type { ResultAsync } from 'neverthrow'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { DataError, LocalDb } from '@workspace/data'
import { openTestDb, readSchema } from '@workspace/data/testing'

import memoTable from '../__fixtures__/memo.surql'
import memoViewStatement from '../__fixtures__/memo-view.surql'
import { memoCommands, memoSchema } from '../__fixtures__/row-memo'
import { FakeLocks } from '../testing'

import { LocalRowStore } from './adapters/local-row-store'
import { RowWritePath, tabPeers } from './row-write-path'

let local: LocalDb

/** Waits for `pending` and answers its value; a failure fails the spec. */
const done = async <T>(pending: ResultAsync<T, DataError>): Promise<T> =>
  (await pending)._unsafeUnwrap()

beforeEach(async () => {
  local = (
    await openTestDb({ database: 'tenant', schema: `${readSchema('tenant')}\n${memoTable}` })
  )._unsafeUnwrap()
})

afterEach(async () => {
  await local.close()
})

/** A tab's write path over the one database, under the lock all tabs share. */
function tab(locks: FakeLocks, peer: string) {
  const store = new LocalRowStore({ local, schema: memoSchema, locks, lockName: 'rows' })

  return {
    store,
    path: new RowWritePath({
      store,
      schema: memoSchema,
      peers: { stamp: peer, documentOf: () => peer },
    }),
  }
}

describe('RowWritePath', () => {
  it("serializes two tabs' writes of one row: the second stamps one past the first, and both wait in the outbox in order", async () => {
    const locks = new FakeLocks()
    const first = tab(locks, '41')
    const second = tab(locks, '51')

    await done(
      first.store.applyUnit(
        [
          {
            table: 'memo',
            id: 'mmo_a',
            version: 1,
            form: 'writer',
            values: { author: 'member:idn_ann', body: 'hello', tag: 'draft' },
            stamps: { tag: { counter: 3, peer: '7' } },
            documents: {},
          },
        ],
        [],
      ),
    )

    const written = await Promise.all([
      first.path.run(memoCommands.setTag, { id: 'mmo_a', tag: 'first' }),
      second.path.run(memoCommands.setTag, { id: 'mmo_a', tag: 'second' }),
    ])

    expect(written.every((result) => result.isOk())).toBe(true)

    const outbox = (await first.store.outbox())._unsafeUnwrap()

    expect(outbox.map(({ sets }) => [sets[0]?.value, sets[0]?.stamp.counter])).toEqual([
      ['first', 4],
      ['second', 5],
    ])
    expect(
      (
        await local.db.query<[Record<string, unknown> | undefined]>(memoViewStatement, {
          id: 'mmo_a',
        })
      )[0],
    ).toMatchObject({ tag: 'second' })
  })

  it('refuses a create without a seed and writes nothing', async () => {
    const { store, path } = tab(new FakeLocks(), '41')

    const refused = await path.run(memoCommands.create, {
      id: 'mmo_new',
      author: 'idn_ann',
      body: 'hi',
    })

    expect(refused._unsafeUnwrapErr().code).toBe('data:WRITE_REJECTED')
    expect((await store.outbox())._unsafeUnwrap()).toEqual([])
  })

  it('gives each tab, and each tab after a restart, peers of its own, one per document it writes', () => {
    const tab = tabPeers()
    const restarted = tabPeers()

    expect(tab.documentOf('memo', 'mmo_a', 'body')).toBe(tab.documentOf('memo', 'mmo_a', 'body'))
    expect(tab.documentOf('memo', 'mmo_a', 'body')).not.toBe(
      restarted.documentOf('memo', 'mmo_a', 'body'),
    )
    expect(tab.documentOf('memo', 'mmo_b', 'body')).not.toBe(
      tab.documentOf('memo', 'mmo_a', 'body'),
    )
    expect(tab.stamp).not.toBe(restarted.stamp)
  })
})
