import { describe, expect, it } from 'vitest'

import { isBoundId } from '@workspace/ids'
import { stampOrder, tabPeers } from '@workspace/replica/rows'
import { memoCommands, memoSchema } from '@workspace/replica/testing'

import { newRowId, rowCommandOf } from './rows'

const author = 'idn_00000000000000aa.0000000000'

describe('the smoke row commands', () => {
  it('mints a create under an id bound to its creator, its text as a document update', async () => {
    const { id, seed } = await newRowId(memoSchema, 'memo', author)
    const create = rowCommandOf(
      memoSchema,
      memoCommands.create,
      { id, author: `member:${author}`, body: 'hello' },
      { peers: tabPeers(), seed },
    )._unsafeUnwrap()

    expect(await isBoundId(id, 'mmo', author, seed)).toBe(true)
    expect(create).toEqual(expect.objectContaining({ table: 'memo', id, op: 'create', seed }))
    expect(create.documents.map(({ field }) => field)).toEqual(['body'])
  })

  it('builds an update on what the device holds, stamped past it, and a delete', async () => {
    const { id } = await newRowId(memoSchema, 'memo', author)
    const peers = tabPeers()
    const base = {
      table: 'memo',
      id,
      version: 1,
      form: 'writer' as const,
      values: { tag: 'old' },
      stamps: { tag: { counter: 4, peer: '7' } },
    }
    const update = rowCommandOf(
      memoSchema,
      memoCommands.setTag,
      { id, tag: 'new' },
      { peers, base },
    )._unsafeUnwrap()
    const removal = rowCommandOf(
      memoSchema,
      memoCommands.remove,
      { id },
      { peers, base },
    )._unsafeUnwrap()

    expect(update.op).toBe('update')
    expect(update.sets).toHaveLength(1)
    expect(stampOrder(update.sets[0]?.stamp, base.stamps.tag)).toBe(1)
    expect(removal).toEqual(expect.objectContaining({ op: 'delete', sets: [], documents: [] }))
  })

  it('refuses a table not delivered by rows', async () => {
    await expect(newRowId(memoSchema, 'profile', author)).rejects.toThrow('not delivered by rows')
  })
})
