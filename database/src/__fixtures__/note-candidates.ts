/**
 * A note-shaped entity as a candidate of the parity, with the table that matches it, and the same
 * note as a branch's base declared it before a business commit gave it a visibility field, a read
 * rule by it and writes left to the owner's level, with the table that matches that. The specs of
 * the parity build on them, never on the repository's own contract, which a business commit
 * changes.
 */

import { CONTRACT_ROLES } from '@workspace/kernel'
import type { TableModel } from '@workspace/modeling'
import type { ModelEntity, ResolvedValue } from '@workspace/ui-contract'

import type { Candidate } from '../entity-parity'

export const { admin: ADMIN, member: MEMBER } = CONTRACT_ROLES

export const TEXT: ResolvedValue = { type: 'string', minLength: 1, maxLength: 500 }
export const VISIBILITY: ResolvedValue = { type: 'string', enum: ['private', 'organisation'] }
export const PLAIN: ResolvedValue = { type: 'string' }

/** A note-shaped entity, owned by its author, that members read and publish. */
export const NOTE: ModelEntity = {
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
export const VALUES: Readonly<Record<string, ResolvedValue>> = {
  id: PLAIN,
  author: PLAIN,
  text: TEXT,
  visibility: VISIBILITY,
  created_at: PLAIN,
}

export const candidate = (entity: ModelEntity = NOTE, values = VALUES): Candidate => ({
  entity,
  valueOf: (field) => values[field],
})

/** The note's table as the database reports it when it matches the note above. */
export const TABLE: TableModel = {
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

/** The note as the base declared it: no visibility field, no read rule, its writes by role. */
const { read: _read, ...unread } = NOTE
const { visibility: _visibility, ...fieldsBefore } = NOTE.fields

export const NOTE_BEFORE: ModelEntity = {
  ...unread,
  can: {
    [MEMBER]: { create: 'any', update: 'own', delete: 'own' },
    [ADMIN]: { create: 'any', update: 'any', delete: 'any' },
  },
  fields: fieldsBefore,
}

/** The visibility column a business commit asks the note's table for, as the schema writes it. */
export const VISIBILITY_COLUMN: Pick<TableModel, 'fields' | 'asserts' | 'defaults'> = {
  fields: TABLE.fields,
  asserts: TABLE.asserts,
  defaults: TABLE.defaults ?? {},
}

const { visibility: _field, ...tableFields } = TABLE.fields
const { visibility: _assert, ...tableAsserts } = TABLE.asserts
const { read: _tableRead, ...tableUnread } = TABLE

/** The note's table before the implementation follows the business commit: it matches the base. */
export const TABLE_BEFORE: TableModel = {
  ...tableUnread,
  fields: tableFields,
  asserts: tableAsserts,
  defaults: { created_at: 'time::now()' },
  abilities: { owner: 'author', can: NOTE_BEFORE.can ?? {} },
}
