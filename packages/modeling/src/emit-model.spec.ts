import { describe, expect, it } from 'vitest'

import { CONTRACT_ROLES } from '@workspace/kernel'

import type { CommandFile, ShapeFile } from './collect'
import { emitModel, emitReplicaSchema } from './emit-model'
import type { SchemaModel } from './schema-structure'
import { parseShape } from './shape-dialect'

const schema: SchemaModel = {
  tables: {
    identity: {
      replicate: 'none',
      idPrefix: 'idn',
      asserts: {},
      indexes: {},
      fields: { email: { kind: 'scalar', name: 'string' } },
    },
    profile: {
      region: 'private',
      idPrefix: 'prf',
      crdt: { bio: 'text' },
      readonlyFields: ['identity', 'created_at'],
      asserts: {},
      indexes: {},
      fields: {
        identity: { kind: 'record', tables: ['identity'] },
        name: { kind: 'scalar', name: 'string' },
        bio: { kind: 'option', inner: { kind: 'scalar', name: 'string' } },
        created_at: { kind: 'scalar', name: 'datetime' },
      },
    },
    note: {
      region: 'tenant',
      idPrefix: 'nte',
      crdt: { text: 'text' },
      readonlyFields: ['author', 'created_at'],
      asserts: {},
      indexes: {},
      fields: {
        author: { kind: 'record', tables: ['member'] },
        text: { kind: 'scalar', name: 'string' },
        created_at: { kind: 'scalar', name: 'datetime' },
      },
      abilities: {
        owner: 'author',
        can: {
          [CONTRACT_ROLES.member]: { create: 'any', update: 'own', delete: 'own' },
          [CONTRACT_ROLES.admin]: { create: 'any', update: 'any', delete: 'any' },
        },
      },
    },
  },
}

const place = {
  name: 'profile',
  module: 'user',
  moduleDir: 'features/user',
  componentDir: 'features/user/presentation/pages/profile',
}

const body = 'SELECT id, name, bio FROM profile WHERE identity = $identity LIMIT 1;\n'

const shape: ShapeFile = {
  ...place,
  path: `${place.componentDir}/profile.shape.surql`,
  id: 'user.profile',
  header: {
    kind: 'shape',
    params: [{ name: 'identity', type: 'record<identity>' }],
    server: false,
  },
  body,
  ast: parseShape(body),
  tables: ['profile'],
  region: 'private',
  resultType: 'Array<{ id: ProfileId; name: string; bio?: string | undefined }>',
}

const commands: CommandFile = {
  ...place,
  path: `${place.componentDir}/profile.commands.surql`,
  id: 'user.profile',
  commands: [
    {
      id: 'user.profile.updateBio',
      name: 'updateBio',
      header: {
        kind: 'command',
        name: 'updateBio',
        params: [
          { name: 'id', type: 'record<profile>' },
          { name: 'bio', type: 'option<string>' },
        ],
        allow: ['record'],
        deny: [],
      },
      body: 'UPDATE $id SET bio = $bio;\n',
      tables: ['profile'],
      region: 'private',
      ops: [{ op: 'text.update', record: 'id', field: 'bio', value: { param: 'bio' } }],
    },
  ],
}

describe('emitModel', () => {
  const files = emitModel({ shape, commands }, schema)

  it('writes one model module and a declaration per .surql file', () => {
    expect(files.map((file) => file.path)).toEqual([
      `${place.componentDir}/profile.model.gen.ts`,
      `${place.componentDir}/profile.shape.surql.d.ts`,
      `${place.componentDir}/profile.commands.surql.d.ts`,
    ])
  })

  it('generates typed shape and command objects with parameter schemas', () => {
    expect(files[0]?.text).toMatchSnapshot()
    expect(files[1]?.text).toMatchSnapshot()
    expect(files[2]?.text).toMatchSnapshot()
  })

  it('gives every command the schema of its parameters', () => {
    expect(files[0]?.text).toContain('    schema: UpdateBioParamsSchema,')
  })

  it('is byte-for-byte stable', () => {
    expect(emitModel({ shape, commands }, schema)).toEqual(files)
  })
})

describe('emitReplicaSchema', () => {
  it('names the read rule and the row columns of a table delivered by rows, and keeps those columns out of its fields', () => {
    const text = emitReplicaSchema({
      tables: {
        memo: {
          region: 'tenant',
          idPrefix: 'mmo',
          crdt: { body: 'text' },
          asserts: {},
          indexes: {},
          read: { roles: [CONTRACT_ROLES.admin, CONTRACT_ROLES.member] },
          abilities: { owner: 'author', can: { [CONTRACT_ROLES.member]: { create: 'any' } } },
          fields: {
            author: { kind: 'record', tables: ['member'] },
            body: { kind: 'scalar', name: 'string' },
            row_version: { kind: 'scalar', name: 'int' },
            row_stamps: { kind: 'option', inner: { kind: 'object', fields: {} } },
            body_doc: { kind: 'option', inner: { kind: 'scalar', name: 'bytes' } },
          },
        },
      },
    })

    expect(text).toContain(
      "  memo: { region: 'tenant', fields: { author: { kind: 'record', table: 'member' }, body: { kind: 'text' } }, read: { roles: ['admin', 'member'] }, rows: { idPrefix: 'mmo', version: 'row_version', stamps: 'row_stamps', documents: { body: 'body_doc' } }, owner: 'author', can: { member: { create: 'any' } } },",
    )
  })

  it('lists every field of replicated tables with its kind', () => {
    expect(emitReplicaSchema(schema)).toMatchSnapshot()
  })

  it('names the region whose documents hold each replicated table, and leaves server-only tables out', () => {
    const text = emitReplicaSchema(schema)

    expect(text).toContain(
      "  profile: { region: 'private', fields: { identity: { kind: 'record', table: 'identity', readonly: true }, name: { kind: 'plain' }, bio: { kind: 'text' }, created_at: { kind: 'datetime', readonly: true } } },",
    )
    expect(text).not.toContain('  identity:')
  })

  it('emits the owner field and the abilities of a table after its fields', () => {
    expect(emitReplicaSchema(schema)).toContain(
      "  note: { region: 'tenant', fields: { author: { kind: 'record', table: 'member', readonly: true }, text: { kind: 'text' }, created_at: { kind: 'datetime', readonly: true } }, owner: 'author', can: { member: { create: 'any', update: 'own', delete: 'own' }, admin: { create: 'any', update: 'any', delete: 'any' } } },",
    )
  })

  it('marks a server-owned table after its fields, with the fields it leaves to devices', () => {
    const text = emitReplicaSchema({
      tables: {
        entry: {
          region: 'private',
          idPrefix: 'ent',
          serverOwned: { deviceFields: ['read_at'] },
          asserts: {},
          indexes: {},
          fields: {
            kind: { kind: 'scalar', name: 'string' },
            read_at: { kind: 'option', inner: { kind: 'scalar', name: 'datetime' } },
          },
        },
      },
    })

    expect(text).toContain(
      "  entry: { region: 'private', fields: { kind: { kind: 'plain' }, read_at: { kind: 'datetime' } }, serverOwned: { deviceFields: ['read_at'] } },",
    )
    expect(emitReplicaSchema(schema)).not.toContain('serverOwned')
  })

  it('marks the fields a device sets only when it creates the record, and no other', () => {
    expect(emitReplicaSchema(schema)).toContain("name: { kind: 'plain' }")
    expect(emitReplicaSchema(schema)).toContain("created_at: { kind: 'datetime', readonly: true }")
  })
})
