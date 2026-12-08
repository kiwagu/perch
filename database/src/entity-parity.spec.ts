import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { CONTRACT_ROLES, CONTRACT_VALUES } from '@workspace/kernel'
import type { TableModel } from '@workspace/modeling'
import { loadContract, type ModelEntity, type ResolvedValue } from '@workspace/ui-contract'

import {
  type Candidate,
  candidateOf,
  entityMismatches,
  literalDefault,
  type ParityAspect,
} from './entity-parity'

const ROOT = join(import.meta.dirname, '../..')

const { admin: ADMIN, member: MEMBER } = CONTRACT_ROLES

const TEXT: ResolvedValue = { type: 'string', minLength: 1, maxLength: 500 }
const VISIBILITY: ResolvedValue = { type: 'string', enum: ['private', 'organisation'] }
const PLAIN: ResolvedValue = { type: 'string' }

/** A note-shaped entity, owned by its author, that members read and publish. */
const NOTE: ModelEntity = {
  name: 'note',
  table: 'note',
  region: 'tenant',
  id: 'nte',
  owner: 'author',
  can: { [MEMBER]: { create: 'any' } },
  read: { roles: [ADMIN, MEMBER], visibleBy: 'visibility' },
  actions: {},
  unique: [],
  index: [],
  fields: {
    id: { type: 'string', readonly: true },
    author: { type: 'string', readonly: true, record: 'member' },
    text: { type: 'string', minLength: 1, maxLength: 500, readonly: false, crdt: 'text' },
    visibility: {
      type: 'string',
      enum: ['private', 'organisation'],
      default: 'private',
      readonly: false,
      crdt: 'none',
    },
    created_at: { type: 'string', format: 'date-time', readonly: true },
  },
}

/** The values of the note's fields, as its own contract resolves them. */
const VALUES: Readonly<Record<string, ResolvedValue>> = {
  id: PLAIN,
  author: PLAIN,
  text: TEXT,
  visibility: VISIBILITY,
  created_at: PLAIN,
}

const candidate = (entity: ModelEntity = NOTE, values = VALUES): Candidate => ({
  entity,
  valueOf: (field) => values[field],
})

/** The note's table as the database reports it when it matches the note above. */
const TABLE: TableModel = {
  fields: {
    author: { kind: 'record', tables: ['member'] },
    text: { kind: 'scalar', name: 'string' },
    visibility: { kind: 'scalar', name: 'string' },
    created_at: { kind: 'scalar', name: 'datetime' },
  },
  asserts: {
    text: 'string::len($value) >= 1 AND string::len($value) <= 500',
    visibility: "$value INSIDE ['private', 'organisation']",
  },
  indexes: {},
  region: 'tenant',
  idPrefix: 'nte',
  crdt: { text: 'text' },
  readonlyFields: ['author', 'created_at'],
  abilities: { owner: 'author', can: { [MEMBER]: { create: 'any' } } },
  read: { roles: [MEMBER, ADMIN], visibleBy: 'visibility' },
  defaults: { visibility: "'private'", created_at: 'time::now()' },
}

const of = (aspect: ParityAspect, table: TableModel | undefined, held = candidate()) =>
  entityMismatches(held, table, {}).filter((mismatch) => mismatch.aspect === aspect)

describe('entityMismatches', () => {
  it('finds none for a table that matches its entity, the roles read in any order', () => {
    expect(entityMismatches(candidate(), TABLE, {})).toEqual([])
  })

  it('finds a table that is missing as one mismatch of its fields', () => {
    expect(entityMismatches(candidate(), undefined, {})).toEqual([
      { aspect: 'fields', expected: 'note', actual: undefined },
    ])
  })

  it('finds a field of the entity the table lacks', () => {
    const { visibility: _, ...fields } = TABLE.fields

    expect(of('fields', { ...TABLE, fields })).toEqual([
      {
        aspect: 'fields',
        field: 'visibility',
        expected: 'a field of the table',
        actual: undefined,
      },
    ])
  })

  it('finds another region or id prefix', () => {
    expect(of('place', { ...TABLE, region: 'private' })).toHaveLength(1)
  })

  it('finds other crdt or read-only marks', () => {
    expect(of('marks', { ...TABLE, crdt: {} })).toHaveLength(1)
    expect(of('marks', { ...TABLE, readonlyFields: ['author'] })).toHaveLength(1)
  })

  it('finds another owner or other abilities', () => {
    expect(of('abilities', { ...TABLE, abilities: { owner: 'author', can: {} } })).toHaveLength(1)
  })

  it('finds a unique set of the entity the table does not hold as a unique index', () => {
    expect(of('unique', TABLE, candidate({ ...NOTE, unique: [['text']] }))).toEqual([
      { aspect: 'unique', expected: 'text', actual: undefined },
    ])
  })

  it('finds a read rule the table states otherwise, or does not state', () => {
    expect(of('read', { ...TABLE, read: { roles: [ADMIN], visibleBy: 'visibility' } })).toEqual([
      {
        aspect: 'read',
        expected: { roles: [ADMIN, MEMBER], visibleBy: 'visibility' },
        actual: { roles: [ADMIN], visibleBy: 'visibility' },
      },
    ])
    const { read: _, ...unread } = TABLE

    expect(of('read', unread)).toHaveLength(1)
    const { read: _read, ...unreadNote } = NOTE

    expect(of('read', TABLE, candidate(unreadNote))).toHaveLength(1)
  })

  it("finds a default the contract declares that the table's DEFAULT does not state", () => {
    expect(of('defaults', { ...TABLE, defaults: { visibility: "'organisation'" } })).toEqual([
      { aspect: 'defaults', field: 'visibility', expected: 'private', actual: "'organisation'" },
    ])
    expect(of('defaults', { ...TABLE, defaults: {} })).toEqual([
      { aspect: 'defaults', field: 'visibility', expected: 'private', actual: undefined },
    ])
  })

  it('ignores a default only the table has, an expression the contract does not state', () => {
    expect(of('defaults', { ...TABLE, defaults: { visibility: "'private'" } })).toEqual([])
    expect(of('defaults', TABLE)).toEqual([])
  })

  it("finds a field whose assert states other limits than the candidate's own value", () => {
    expect(
      of('limits', TABLE, candidate(NOTE, { ...VALUES, text: { ...TEXT, maxLength: 200 } })),
    ).toEqual([
      {
        aspect: 'limits',
        field: 'text',
        expected: { min: 1, max: 200, email: false, unread: [] },
        actual: { min: 1, max: 500, email: false, unread: [] },
      },
    ])
    expect(
      of('limits', {
        ...TABLE,
        asserts: {
          ...TABLE.asserts,
          visibility: "$value INSIDE ['private', 'organisation', 'team']",
        },
      }),
    ).toHaveLength(1)
  })

  it('finds a field the candidate resolves no value for', () => {
    const { visibility: _, ...values } = VALUES

    expect(of('limits', TABLE, candidate(NOTE, values))).toEqual([
      {
        aspect: 'limits',
        field: 'visibility',
        expected: 'a value of the contract',
        actual: undefined,
      },
    ])
  })
})

describe('literalDefault', () => {
  it('reads a quoted string, a number and a boolean as the database prints them', () => {
    expect(literalDefault("'private'")).toBe('private')
    expect(literalDefault('"organisation"')).toBe('organisation')
    expect(literalDefault('3')).toBe(3)
    expect(literalDefault('-1.5')).toBe(-1.5)
    expect(literalDefault('true')).toBe(true)
    expect(literalDefault('false')).toBe(false)
  })

  it('reads an expression, and no default, as no literal', () => {
    expect(literalDefault('time::now()')).toBeUndefined()
    expect(literalDefault(undefined)).toBeUndefined()
  })
})

/** The kernel's generated values by name, as the parity spec reads them. */
const KERNEL_VALUES: Readonly<Record<string, ResolvedValue>> = CONTRACT_VALUES

describe('candidateOf', () => {
  const { contract } = loadContract(ROOT)

  if (contract === undefined) {
    throw new Error('the contract does not load')
  }

  it("gives each field of the repository's model the value the kernel's generated values hold", () => {
    const differ = Object.values(contract.model.entities).flatMap(({ name, fields }) =>
      Object.keys(fields).filter(
        (field) =>
          JSON.stringify(candidateOf(contract, name)?.valueOf(field)) !==
          JSON.stringify(KERNEL_VALUES[`${name}.${field}`]),
      ),
    )

    expect(differ).toEqual([])
  })

  it('gives no candidate for an entity the contract does not declare', () => {
    expect(candidateOf(contract, 'nothing')).toBeUndefined()
  })
})
