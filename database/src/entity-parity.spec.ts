import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import type { TableModel } from '@workspace/modeling'
import { loadContract, type ModelEntity, type ResolvedValue } from '@workspace/ui-contract'

import { ADMIN, candidate, MEMBER, NOTE, TABLE, TEXT, VALUES } from './__fixtures__/note-candidates'
import {
  type Candidate,
  candidateOf,
  candidateValues,
  entityMismatches,
  literalDefault,
  type ParityAspect,
} from './entity-parity'

const ROOT = join(import.meta.dirname, '../..')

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

/** The note's table with its visibility column declared `type`, asserting `assert`. */
const visibilityColumn = (type: TableModel['fields'][string], assert: string): TableModel => ({
  ...TABLE,
  fields: { ...TABLE.fields, visibility: type },
  asserts: { ...TABLE.asserts, visibility: assert },
})

const STRING = { kind: 'scalar', name: 'string' } as const
const NONE_GUARDED = "$value = NONE OR $value INSIDE ['private', 'organisation']"

describe('entityMismatches and the visible field of a read rule', () => {
  it('holds the field the read rule names visible to the form modeling takes for it', () => {
    const visibleForm = (table: TableModel) =>
      entityMismatches(candidate(), table, {}).filter(
        ({ aspect, field }) => aspect === 'read' && field === 'visibility',
      )

    expect(visibleForm(TABLE)).toEqual([])
    expect(visibleForm(visibilityColumn({ kind: 'option', inner: STRING }, NONE_GUARDED))).toEqual([
      expect.objectContaining({ aspect: 'read', field: 'visibility' }),
    ])
    expect(visibleForm(visibilityColumn(STRING, NONE_GUARDED))).toEqual([
      expect.objectContaining({ aspect: 'read', field: 'visibility' }),
    ])
  })

  it('takes a column that may be NONE for a field with a default that no read rule names', () => {
    const { read: _read, ...unread } = NOTE

    expect(
      entityMismatches(
        candidate(unread),
        visibilityColumn({ kind: 'option', inner: STRING }, NONE_GUARDED),
        {},
      ).filter(({ aspect }) => aspect === 'defaults'),
    ).toEqual([])
  })
})

describe('candidateValues', () => {
  it('gives each field of each candidate the value its own contract resolves, by entity and field', () => {
    expect(candidateValues([candidate()])).toEqual(
      Object.fromEntries(Object.entries(VALUES).map(([field, value]) => [`note.${field}`, value])),
    )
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

describe('candidateOf', () => {
  const { contract } = loadContract(ROOT)

  if (contract === undefined) {
    throw new Error('the contract does not load')
  }

  /** The contract's platform with a model of the note alone, as a contract declaring it. */
  const declaring = {
    model: { document: {}, entities: { note: NOTE } },
    screens: { platform: contract.screens.platform },
  }

  it('gives each field of the entity the value its own contract resolves for it', () => {
    const held = candidateOf(declaring, 'note')

    expect(held?.entity).toBe(NOTE)
    expect(held?.valueOf('text')).toMatchObject(TEXT)
    expect(held?.valueOf('visibility')).toMatchObject({ enum: ['private', 'organisation'] })
    expect(held?.valueOf('nothing')).toBeUndefined()
  })

  it('gives no candidate for an entity the contract does not declare', () => {
    expect(candidateOf(declaring, 'nothing')).toBeUndefined()
  })
})
