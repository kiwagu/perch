import { describe, expect, it } from 'vitest'

import { fieldOf, type ReplicaSchema, serverOwnedOf, tablesOf } from './schema'

const schema: ReplicaSchema = {
  profile: {
    region: 'private',
    fields: { identity: { kind: 'record', table: 'identity' }, name: { kind: 'plain' } },
  },
  note: { region: 'public', fields: {} },
}

describe('replica schema', () => {
  it('finds a field of a replicated table', () => {
    expect(fieldOf(schema, 'profile', 'identity')).toEqual({ kind: 'record', table: 'identity' })
    expect(fieldOf(schema, 'profile', 'name')).toEqual({ kind: 'plain' })
    expect(fieldOf(schema, 'profile', 'nickname')).toBeUndefined()
  })

  it('finds no field or table under a name every object inherits', () => {
    for (const name of ['constructor', 'toString', 'hasOwnProperty', '__proto__']) {
      expect(fieldOf(schema, 'profile', name)).toBeUndefined()
      expect(fieldOf(schema, name, 'fields')).toBeUndefined()
    }
  })

  it('finds the fields a server-owned table leaves to devices, and nothing for another table', () => {
    const marked: ReplicaSchema = {
      ...schema,
      entry: {
        region: 'private',
        fields: { read_at: { kind: 'datetime' } },
        serverOwned: { deviceFields: ['read_at'] },
      },
    }

    expect(serverOwnedOf(marked, 'entry')).toEqual({ deviceFields: ['read_at'] })
    expect(serverOwnedOf(marked, 'profile')).toBeUndefined()
    expect(serverOwnedOf(marked, 'constructor')).toBeUndefined()
  })

  it('lists the tables of a region', () => {
    expect(tablesOf(schema, 'private')).toEqual(['profile'])
    expect(tablesOf(schema, 'tenant')).toEqual([])
  })
})
