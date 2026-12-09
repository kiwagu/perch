import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import { readSchema } from '@workspace/data/testing'

import { loadSchemaModel, parseStructure, type StructureInfo } from './schema-structure'

const fixture = JSON.parse(
  readFileSync(new URL('./__fixtures__/info-structure.json', import.meta.url), 'utf8'),
) as StructureInfo
const schemaText = readSchema('directory')

describe('parseStructure', () => {
  const { model, problems } = parseStructure(fixture, schemaText)

  it('reads field types from the database structure', () => {
    expect(model.tables['identity']?.fields['email']).toEqual({ kind: 'scalar', name: 'string' })
    expect(model.tables['identity']?.fields['password']).toEqual({ kind: 'scalar', name: 'string' })
    expect(model.tables['identity']?.fields['created_at']).toEqual({
      kind: 'scalar',
      name: 'datetime',
    })
    expect(model.tables['profile']?.fields['identity']).toEqual({
      kind: 'record',
      tables: ['identity'],
    })
    expect(model.tables['profile']?.fields['bio']).toEqual({
      kind: 'option',
      inner: { kind: 'scalar', name: 'string' },
    })
  })

  it('reads the annotations from the schema text', () => {
    expect(model.tables['profile']).toMatchObject({
      region: 'private',
      idPrefix: 'prf',
      crdt: { bio: 'text' },
      readonlyFields: ['created_at', 'email', 'identity'],
    })
    expect(model.tables['identity']).toMatchObject({ replicate: 'none', idPrefix: 'idn' })
    expect(model.tables['_replica_update']).toMatchObject({ replicate: 'none' })
    expect(problems).toEqual([])
  })

  it('reads relations and nested object fields', () => {
    const info: StructureInfo = {
      db: {
        params: [],
        tables: [
          { name: 'shelf', kind: { kind: 'NORMAL' } },
          { name: 'keeps', kind: { kind: 'RELATION', in: ['identity'], out: ['shelf'] } },
        ],
      },
      tables: {
        shelf: {
          fields: [
            { name: 'address', kind: 'none | object' },
            { name: 'address.city', kind: 'string' },
            { name: 'tags', kind: 'array<string>' },
            { name: 'tags.*', kind: 'string' },
          ],
          indexes: [],
        },
        keeps: { fields: [{ name: 'side', kind: "'front' | 'back'" }], indexes: [] },
      },
    }
    const text =
      '-- @region tenant\n-- @id shf\nDEFINE TABLE shelf;\n-- @region tenant\n-- @id kep\nDEFINE TABLE keeps TYPE RELATION;'
    const parsed = parseStructure(info, text).model

    expect(parsed.tables['keeps']?.relation).toEqual({ in: ['identity'], out: ['shelf'] })
    expect(parsed.tables['shelf']?.fields).toEqual({
      address: {
        kind: 'option',
        inner: { kind: 'object', fields: { city: { kind: 'scalar', name: 'string' } } },
      },
      tags: { kind: 'array', inner: { kind: 'scalar', name: 'string' } },
    })
  })

  it('keeps asserts and indexes beside the field types, empty for a table without', () => {
    const info: StructureInfo = {
      db: {
        params: [],
        tables: [
          { name: 'shelf', kind: { kind: 'NORMAL' } },
          { name: 'rack', kind: { kind: 'NORMAL' } },
        ],
      },
      tables: {
        shelf: {
          fields: [
            { name: 'label', kind: 'string', assert: 'string::len($value) <= 60' },
            { name: 'address', kind: 'none | object' },
            { name: 'address.city', kind: 'string', assert: 'string::len($value) > 1' },
          ],
          indexes: [{ name: 'shelf_label', cols: ['label'], index: 'UNIQUE' }],
        },
        rack: { fields: [{ name: 'size', kind: 'int' }], indexes: [] },
      },
    }
    const text =
      '-- @region tenant\n-- @id shf\nDEFINE TABLE shelf;\n-- @region tenant\n-- @id rck\nDEFINE TABLE rack;'
    const parsed = parseStructure(info, text).model

    expect(parsed.tables['shelf']?.asserts).toEqual({
      label: 'string::len($value) <= 60',
      'address.city': 'string::len($value) > 1',
    })
    expect(parsed.tables['shelf']?.indexes).toEqual({
      shelf_label: { fields: ['label'], unique: true },
    })
    expect(parsed.tables['shelf']?.fields['label']).toEqual({ kind: 'scalar', name: 'string' })
    expect(parsed.tables['rack']?.asserts).toEqual({})
    expect(parsed.tables['rack']?.indexes).toEqual({})
  })

  it('reports tables and fields whose annotations are missing or wrong', () => {
    const info: StructureInfo = {
      db: {
        params: [],
        tables: [
          { name: 'a', kind: { kind: 'NORMAL' } },
          { name: 'b', kind: { kind: 'NORMAL' } },
          { name: 'c', kind: { kind: 'NORMAL' } },
          { name: 'd', kind: { kind: 'NORMAL' } },
        ],
      },
      tables: {
        a: { fields: [], indexes: [] },
        b: {
          fields: [
            { name: 'n', kind: 'int' },
            { name: 'o', kind: 'string' },
            { name: 'p', kind: 'object' },
            { name: 'p.q', kind: 'string' },
          ],
          indexes: [],
        },
        c: { fields: [], indexes: [] },
        d: { fields: [{ name: 'm', kind: 'string' }], indexes: [] },
      },
    }
    const text = [
      'DEFINE TABLE a;',
      '-- @region private',
      '-- @id bbb',
      'DEFINE TABLE b;',
      '-- @crdt text',
      'DEFINE FIELD n ON b TYPE int;',
      '-- @readonly yes',
      'DEFINE FIELD o ON b TYPE string;',
      'DEFINE FIELD p ON b TYPE object;',
      '-- @readonly',
      'DEFINE FIELD p.q ON b TYPE string;',
      '-- @region private',
      'DEFINE TABLE c;',
      '-- @replicate none',
      'DEFINE TABLE d;',
      '-- @readonly',
      'DEFINE FIELD m ON d TYPE string;',
    ].join('\n')

    expect(parseStructure(info, text).problems).toEqual([
      'table a: declare exactly one of -- @region <private|public|tenant> or -- @replicate none',
      'table b: field n is int, a @crdt text field must be a string',
      'table b: field o: -- @readonly takes no value, got "yes"',
      'table b: field p.q: -- @readonly marks a top-level field only',
      'table c: a replicated table needs -- @id <prefix>',
      'table d: field m: -- @readonly needs a replicated table (-- @region)',
    ])
  })

  it('reads the server-owned annotation of a table, a name with a hyphen, with the fields it leaves to devices', () => {
    const info: StructureInfo = {
      db: { params: [], tables: [{ name: 'entry', kind: { kind: 'NORMAL' } }] },
      tables: {
        entry: {
          fields: [
            { name: 'kind', kind: 'string' },
            { name: 'read_at', kind: 'option<datetime>' },
          ],
          indexes: [],
        },
      },
    }
    const text = [
      '-- @region private',
      '-- @id ent',
      '-- @server-owned read_at',
      'DEFINE TABLE entry;',
    ].join('\n')
    const parsed = parseStructure(info, text)

    expect(parsed.problems).toEqual([])
    expect(parsed.model.tables['entry']?.serverOwned).toEqual({ deviceFields: ['read_at'] })
    expect(parsed.model.tables['entry']?.region).toBe('private')
  })

  it('leaves a table without the server-owned annotation unmarked', () => {
    expect(model.tables['profile']?.serverOwned).toBeUndefined()
  })

  it('accepts the tenant region and refuses a region it does not know', () => {
    const info: StructureInfo = {
      db: {
        params: [],
        tables: [
          { name: 'note', kind: { kind: 'NORMAL' } },
          { name: 'memo', kind: { kind: 'NORMAL' } },
        ],
      },
      tables: { note: { fields: [], indexes: [] }, memo: { fields: [], indexes: [] } },
    }
    const text = [
      '-- @region tenant',
      '-- @id nte',
      'DEFINE TABLE note;',
      '-- @region org',
      '-- @id mem',
      'DEFINE TABLE memo;',
    ].join('\n')
    const parsed = parseStructure(info, text)

    expect(parsed.model.tables['note']).toMatchObject({ region: 'tenant', idPrefix: 'nte' })
    expect(parsed.problems).toEqual(['table memo: unknown region org'])
  })
})

describe('loadSchemaModel', () => {
  it('applies the schema to an embedded database and reads it back', async () => {
    const { model, problems } = (await loadSchemaModel(schemaText))._unsafeUnwrap()

    expect(Object.keys(model.tables).sort()).toEqual([
      '_replica_cursor',
      '_replica_head',
      '_replica_outbox',
      '_replica_peer',
      '_replica_projected',
      '_replica_snapshot',
      '_replica_update',
      '_row_base',
      '_row_outbox',
      '_row_tombstone',
      'account',
      'device_session',
      'identity',
      'invitation',
      'job',
      'membership',
      'membership_revision',
      'passkey',
      'profile',
      'settings',
      'tenant',
      'two_factor',
      'verification',
    ])
    expect(model.tables['profile']?.region).toBe('private')
    expect(model.tables['tenant']).toMatchObject({ replicate: 'none', idPrefix: 'tnt' })
    expect(problems).toEqual([])
  })

  it('keeps each field assert and each index of the schema', async () => {
    const { model } = (await loadSchemaModel(schemaText))._unsafeUnwrap()
    const profile = model.tables['profile']

    expect(profile?.asserts['bio']).toContain('string::len')
    expect(profile?.asserts['created_at']).toBeUndefined()
    expect(profile?.indexes).toEqual({ profile_identity: { fields: ['identity'], unique: true } })
    expect(model.tables['membership']?.indexes).toEqual({
      membership_identity_tenant: { fields: ['identity', 'tenant'], unique: true },
      membership_tenant: { fields: ['tenant'], unique: false },
    })
  })

  it("reads each field's default and assert as the database prints them", async () => {
    const { model } = (
      await loadSchemaModel(
        [
          '-- @replicate none',
          'DEFINE TABLE shelf SCHEMAFULL;',
          "DEFINE FIELD visibility ON shelf TYPE string DEFAULT 'private' ASSERT $value IN ['private', 'organisation'];",
          'DEFINE FIELD count ON shelf TYPE int DEFAULT 3;',
          'DEFINE FIELD label ON shelf TYPE string;',
          'DEFINE FIELD created_at ON shelf TYPE datetime DEFAULT time::now();',
        ].join('\n'),
      )
    )._unsafeUnwrap()
    const shelf = model.tables['shelf']

    expect(shelf?.defaults).toEqual({
      visibility: "'private'",
      count: '3',
      created_at: 'time::now()',
    })
    expect(shelf?.asserts['visibility']).toBe("$value INSIDE ['private', 'organisation']")
    expect(shelf?.defaults).not.toHaveProperty('label')
  })

  it('reads the parameters the schema defines, not the ones the data layer stores for itself', async () => {
    const { params } = (
      await loadSchemaModel(
        'DEFINE PARAM OVERWRITE $shelf_max_length VALUE 60;\nDEFINE PARAM OVERWRITE $rack_max_length VALUE 12;',
      )
    )._unsafeUnwrap()

    expect(params).toEqual({ rack_max_length: '12', shelf_max_length: '60' })
  })

  it('reads the tenant database with its notes in the tenant region', async () => {
    const { model, problems } = (await loadSchemaModel(readSchema('tenant')))._unsafeUnwrap()

    expect(model.tables['note']).toMatchObject({
      region: 'tenant',
      idPrefix: 'nte',
      crdt: { text: 'text' },
      readonlyFields: ['author', 'created_at'],
    })
    expect(model.tables['member']).toMatchObject({ replicate: 'none' })
    expect(model.tables['identity']).toBeUndefined()
    expect(problems).toEqual([])
  })

  it('reads the owner and the abilities of a table', () => {
    const info: StructureInfo = {
      db: { params: [], tables: [{ name: 'note', kind: { kind: 'NORMAL' } }] },
      tables: {
        note: {
          fields: [
            { name: 'author', kind: 'record<member>' },
            { name: 'text', kind: 'string' },
          ],
          indexes: [],
        },
      },
    }
    const text = [
      '-- @region tenant',
      '-- @id nte',
      '-- @owner author',
      '-- @can member create, update:own, delete:own',
      '-- @can admin create, update, delete',
      'DEFINE TABLE OVERWRITE note SCHEMAFULL PERMISSIONS NONE;',
    ].join('\n')

    const { model, problems } = parseStructure(info, text)

    expect(problems).toEqual([])
    expect(model.tables['note']?.abilities).toEqual({
      owner: 'author',
      can: {
        member: { create: 'any', update: 'own', delete: 'own' },
        admin: { create: 'any', update: 'any', delete: 'any' },
      },
    })
  })

  it('puts the read rule on the table, and none when the annotation is refused', () => {
    const info: StructureInfo = {
      db: { params: [], tables: [{ name: 'note', kind: { kind: 'NORMAL' } }] },
      tables: {
        note: {
          fields: [
            { name: 'author', kind: 'record<member>' },
            { name: 'text', kind: 'string' },
            { name: 'row_version', kind: 'int' },
            { name: 'row_stamps', kind: 'none | object' },
          ],
          indexes: [],
        },
      },
    }
    const text = (read: string) =>
      [
        '-- @region tenant',
        '-- @id nte',
        '-- @owner author',
        '-- @can member create',
        `-- @read ${read}`,
        'DEFINE TABLE OVERWRITE note SCHEMAFULL PERMISSIONS NONE;',
      ].join('\n')

    expect(parseStructure(info, text('admin, member'))).toMatchObject({
      model: { tables: { note: { read: { roles: ['admin', 'member'] } } } },
      problems: [],
    })

    const refused = parseStructure(info, text('admin, guest'))

    expect(refused.model.tables['note']).not.toHaveProperty('read')
    expect(refused.problems).toHaveLength(1)
  })

  describe('the columns of a table delivered by rows', () => {
    /** A table `memo` with a read rule, a mergeable text `body`, and the columns `fields` adds. */
    const memo = (fields: ReadonlyArray<{ readonly name: string; readonly kind: string }>) =>
      parseStructure(
        {
          db: { params: [], tables: [{ name: 'memo', kind: { kind: 'NORMAL' } }] },
          tables: {
            memo: {
              fields: [
                { name: 'author', kind: 'record<member>' },
                { name: 'body', kind: 'string' },
                ...fields,
              ],
              indexes: [],
            },
          },
        },
        [
          '-- @region tenant',
          '-- @id mmo',
          '-- @owner author',
          '-- @can member create',
          '-- @read admin, member',
          'DEFINE TABLE memo;',
          '-- @crdt text',
          'DEFINE FIELD body ON memo TYPE string;',
        ].join('\n'),
      ).problems
    /** Each row column as a table declares it, and its kind as the database prints it. */
    const all = [
      { name: 'row_version', declared: 'int', kind: 'int' },
      { name: 'row_stamps', declared: 'option<object>', kind: 'none | object' },
      { name: 'body_doc', declared: 'option<bytes>', kind: 'none | bytes' },
    ]
    const printed = (columns: typeof all) => columns.map(({ name, kind }) => ({ name, kind }))

    it('takes a table that defines its version, its stamps and a document for each mergeable text', () => {
      expect(memo(printed(all))).toEqual([])
    })

    it('refuses a table that lacks one of them, naming the column', () => {
      for (const missing of all) {
        expect(memo(printed(all.filter((field) => field !== missing)))).toEqual([
          `table memo: a table delivered by rows (-- @read) needs the field ${missing.name} ${missing.declared}`,
        ])
      }
    })

    it('refuses one of them typed otherwise, naming the column and both types', () => {
      expect(
        memo([
          { name: 'row_version', kind: 'option<int>' },
          { name: 'row_stamps', kind: 'object' },
          { name: 'body_doc', kind: 'bytes' },
        ]),
      ).toEqual([
        'table memo: field row_version is option<int>, a table delivered by rows (-- @read) needs it int',
        'table memo: field row_stamps is object, a table delivered by rows (-- @read) needs it option<object>',
        'table memo: field body_doc is bytes, a table delivered by rows (-- @read) needs it option<bytes>',
      ])
    })
  })

  it('refuses owner and can annotations on a table outside the tenant region', () => {
    const info: StructureInfo = {
      db: {
        params: [],
        tables: [
          { name: 'profile', kind: { kind: 'NORMAL' } },
          { name: 'page', kind: { kind: 'NORMAL' } },
        ],
      },
      tables: {
        profile: { fields: [{ name: 'identity', kind: 'record<identity>' }], indexes: [] },
        page: { fields: [{ name: 'author', kind: 'record<member>' }], indexes: [] },
      },
    }
    const text = [
      '-- @region private',
      '-- @id prf',
      '-- @can member update',
      'DEFINE TABLE OVERWRITE profile SCHEMAFULL;',
      '-- @region public',
      '-- @id pag',
      '-- @owner author',
      '-- @can admin create',
      'DEFINE TABLE OVERWRITE page SCHEMAFULL;',
    ].join('\n')

    const { model, problems } = parseStructure(info, text)

    expect(problems).toEqual([
      'table profile: @owner and @can belong to a tenant table; private tables declare none',
      'table page: @owner and @can belong to a tenant table; public tables declare none',
    ])
    expect(model.tables['profile']?.abilities).toBeUndefined()
    expect(model.tables['page']?.abilities).toBeUndefined()
  })

  it('reports abilities that are wrong', () => {
    const info: StructureInfo = {
      db: {
        params: [],
        tables: [
          { name: 'note', kind: { kind: 'NORMAL' } },
          { name: 'member', kind: { kind: 'NORMAL' } },
        ],
      },
      tables: {
        note: { fields: [{ name: 'text', kind: 'string' }], indexes: [] },
        member: { fields: [], indexes: [] },
      },
    }
    const text = [
      '-- @region tenant',
      '-- @id nte',
      '-- @owner text',
      '-- @can owner create',
      '-- @can member create:own, update:own, fly',
      '-- @can member delete',
      'DEFINE TABLE OVERWRITE note SCHEMAFULL;',
      '-- @replicate none',
      '-- @can admin create',
      'DEFINE TABLE OVERWRITE member SCHEMAFULL;',
    ].join('\n')

    expect(parseStructure(info, text).problems).toEqual([
      'table note: -- @owner text must name a record<member> field',
      'table note: -- @can needs "<member|admin> <action>[:own], …", got "owner create"',
      'table note: -- @can member: create:own is not allowed, a created record is owned by its author',
      'table note: -- @can member: unknown action "fly"',
      'table note: -- @can member is declared twice',
      'table member: @owner and @can belong to a replicated table, not to -- @replicate none',
    ])
  })
})
