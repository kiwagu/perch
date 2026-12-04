import { describe, expect, it } from 'vitest'

import { annotatedServerOwned } from './server-owned-table'

/** A replicated table's own annotations, with the server-owned line given, or none. */
const own = (
  values?: readonly string[],
  replicated = true,
): ReadonlyMap<string, readonly string[]> =>
  new Map([
    ...(replicated ? [['region', ['private']] as const] : []),
    ...(values ? [['server-owned', values] as const] : []),
  ])

const fields = [{ name: 'kind' }, { name: 'event_at' }, { name: 'read_at' }, { name: 'seen_at' }]

describe('annotatedServerOwned', () => {
  it('marks the table and lists the fields it leaves to devices, in the order written', () => {
    const problems: string[] = []

    expect(annotatedServerOwned('entry', own(['seen_at, read_at']), fields, [], problems)).toEqual({
      deviceFields: ['seen_at', 'read_at'],
    })
    expect(problems).toEqual([])
  })

  it('marks a table that leaves no field to devices', () => {
    const problems: string[] = []

    expect(annotatedServerOwned('entry', own(['']), fields, [], problems)).toEqual({
      deviceFields: [],
    })
    expect(problems).toEqual([])
  })

  it('answers with nothing for a table without the annotation', () => {
    expect(annotatedServerOwned('entry', own(), fields, [], [])).toBeUndefined()
  })

  it('reports the annotation on a table that is not replicated', () => {
    const problems: string[] = []

    expect(
      annotatedServerOwned('entry', own(['read_at'], false), fields, [], problems),
    ).toBeUndefined()
    expect(problems).toEqual([
      'table entry: -- @server-owned needs a replicated table (-- @region)',
    ])
  })

  it('reports the annotation given twice', () => {
    const problems: string[] = []

    expect(
      annotatedServerOwned('entry', own(['read_at', 'seen_at']), fields, [], problems),
    ).toBeUndefined()
    expect(problems).toEqual(['table entry: -- @server-owned is declared twice'])
  })

  it('reports a field the table does not define, a nested or wildcard one, and one named twice', () => {
    const problems: string[] = []

    expect(
      annotatedServerOwned(
        'entry',
        own(['read_at, opened_at, meta.at, tags.*, read_at']),
        [...fields, { name: 'meta' }, { name: 'meta.at' }, { name: 'tags.*' }],
        [],
        problems,
      ),
    ).toBeUndefined()
    expect(problems).toEqual([
      'table entry: -- @server-owned names opened_at, which is not a field of the table',
      'table entry: -- @server-owned leaves top-level fields to devices only, got meta.at',
      'table entry: -- @server-owned leaves top-level fields to devices only, got tags.*',
      'table entry: -- @server-owned names read_at twice',
    ])
  })

  it('reports a field it leaves to devices that -- @readonly keeps from changing', () => {
    const problems: string[] = []

    expect(
      annotatedServerOwned('entry', own(['read_at']), fields, ['read_at'], problems),
    ).toBeUndefined()
    expect(problems).toEqual([
      'table entry: -- @server-owned leaves read_at to devices, which -- @readonly keeps from changing',
    ])
  })
})
