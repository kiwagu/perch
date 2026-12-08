/**
 * One entity of the model held to the table that stores it, aspect by aspect, for the spec that
 * holds the schema to the model: the table exists and has every field; its region and id prefix;
 * its crdt and read-only marks; its owner and abilities; each unique set as a unique index; its
 * read rule (`-- @read`, the roles in any order); each default the model declares (a literal the
 * schema's `DEFAULT` states the same, while a default only the schema has, an expression such as
 * `time::now()`, is the database's own); and each field's `ASSERT`, which states exactly the limits
 * of the field's value. The entity comes as a candidate: as one contract declares it, each field's
 * value resolved against that same contract, so a table is never held to limits another contract
 * resolved.
 */

import { isDeepStrictEqual } from 'node:util'

import { isVisibleFieldForm, type TableModel, VISIBLE_FIELD_FORM } from '@workspace/modeling'
import {
  type Contract,
  type EntityReadRule,
  type ModelEntity,
  type ResolvedValue,
  resolveValue,
} from '@workspace/ui-contract'

import { type Limits, readAssert, unquote } from './assert-limits'

/** An entity as one contract declares it, with each field's value as that contract resolves it. */
export interface Candidate {
  readonly entity: ModelEntity
  readonly valueOf: (field: string) => ResolvedValue | undefined
  /**
   * A field the table must hold in the form a read rule's visible field takes, though the entity's
   * own read rule does not name it: the current contract's `visibleBy`, which a lagging table
   * added early (`heldCandidates`). The entity's own `read.visibleBy` is held to it anyway.
   */
  readonly visibleField?: string
}

export type ParityAspect =
  | 'fields'
  | 'place'
  | 'marks'
  | 'abilities'
  | 'unique'
  | 'read'
  | 'defaults'
  | 'limits'

/** One way the table differs from its entity: what the entity expects and what the table has. */
export interface Mismatch {
  readonly aspect: ParityAspect
  readonly field?: string
  readonly expected: unknown
  readonly actual: unknown
}

/** The record's own id: every table has it without a field definition, so the structure lists none. */
const RECORD_ID = 'id'

/** What a candidate reads of a contract: its model and its platform, which values resolve against. */
export interface DeclaringContract {
  readonly model: Contract['model']
  readonly screens: { readonly platform: Contract['screens']['platform'] }
}

/** The entity `name` as `contract` declares it, each field's value resolved against `contract`. */
export function candidateOf(contract: DeclaringContract, name: string): Candidate | undefined {
  const entity = contract.model.entities[name]

  return entity === undefined
    ? undefined
    : {
        entity,
        valueOf: (field) =>
          resolveValue(`${name}.${field}`, contract.screens.platform, contract.model),
      }
}

/**
 * Each field of each candidate by `<entity>.<field>`, with the value its own contract resolves: the
 * values the schema's length parameters back, held to the candidate the table is held to.
 */
export function candidateValues(candidates: readonly Candidate[]): Record<string, ResolvedValue> {
  return Object.fromEntries(
    candidates.flatMap((held) =>
      Object.keys(held.entity.fields).flatMap((field) => {
        const value = held.valueOf(field)

        return value === undefined ? [] : [[`${held.entity.name}.${field}`, value]]
      }),
    ),
  )
}

/** What a value limits a field to, in the form an assert is read in. */
export function valueLimits(value: ResolvedValue): Limits {
  return {
    ...(value.minLength === undefined ? {} : { min: value.minLength }),
    ...(value.maxLength === undefined ? {} : { max: value.maxLength }),
    email: value.format === 'email',
    ...(value.pattern === undefined ? {} : { pattern: value.pattern }),
    ...(value.enum === undefined ? {} : { members: value.enum.map(String).sort() }),
    unread: [],
  }
}

/** The columns a set of fields covers, whatever their order. */
const setOf = (fields: readonly string[]): string => [...fields].sort().join(',')

/**
 * The value a `DEFAULT` the database prints states, when it is a literal: a quoted string, a
 * number or a boolean; an expression (`time::now()`), and no default, state none.
 */
export function literalDefault(printed: string | undefined): string | number | boolean | undefined {
  if (printed === undefined) {
    return undefined
  }

  if (/^'(?:[^'\\]|\\.)*'$|^"(?:[^"\\]|\\.)*"$/.test(printed)) {
    return unquote(printed)
  }

  if (/^-?\d+(\.\d+)?$/.test(printed)) {
    return Number(printed)
  }

  return printed === 'true' ? true : printed === 'false' ? false : undefined
}

/** A read rule with its roles as a set, for a comparison that ignores their order. */
const readOf = (read: EntityReadRule | undefined) =>
  read === undefined
    ? undefined
    : {
        roles: [...read.roles].sort(),
        ...(read.visibleBy === undefined ? {} : { visibleBy: read.visibleBy }),
      }

/** A mismatch of `aspect` when `expected` and `actual` differ; none when they are equal. */
const unless = (aspect: ParityAspect, expected: unknown, actual: unknown): Mismatch[] =>
  isDeepStrictEqual(expected, actual) ? [] : [{ aspect, expected, actual }]

/**
 * The visible field `name` of a read rule, held to the form modeling takes for `-- @read
 * visible:<field>` (`isVisibleFieldForm`); none when the entity or the table lacks the field, which
 * the fields' own mismatch reports.
 */
function visibleFieldMismatches(
  name: string | undefined,
  entity: ModelEntity,
  table: TableModel,
): Mismatch[] {
  const type = name === undefined ? undefined : table.fields[name]

  if (name === undefined || !(name in entity.fields) || type === undefined) {
    return []
  }

  const column = {
    kind: type.kind === 'scalar' ? type.name : type.kind,
    default: table.defaults?.[name],
    assert: table.asserts[name],
  }

  return isVisibleFieldForm(column)
    ? []
    : [{ aspect: 'read', field: name, expected: VISIBLE_FIELD_FORM, actual: column }]
}

/**
 * Each way `table` differs from the candidate's entity, by aspect; a missing table is one
 * mismatch of the fields. `params` are the schema's parameters, which a length bound may name.
 */
export function entityMismatches(
  candidate: Candidate,
  table: TableModel | undefined,
  params: Readonly<Record<string, string>>,
): Mismatch[] {
  const { entity } = candidate

  if (table === undefined) {
    return [{ aspect: 'fields', expected: entity.table, actual: undefined }]
  }

  const fields = Object.entries(entity.fields)
  const crdt = fields
    .flatMap(([name, field]) =>
      field.crdt === undefined || field.crdt === 'none' ? [] : [[name, field.crdt]],
    )
    .sort()
  const readonly = fields
    .filter(([name, field]) => field.readonly && name !== RECORD_ID)
    .map(([name]) => name)
    .sort()
  const unique = Object.values(table.indexes)
    .filter((index) => index.unique)
    .map((index) => setOf(index.fields))

  return [
    ...fields
      .filter(([name]) => name !== RECORD_ID && !(name in table.fields))
      .map(
        ([name]): Mismatch => ({
          aspect: 'fields',
          field: name,
          expected: 'a field of the table',
          actual: undefined,
        }),
      ),
    ...unless(
      'place',
      { region: entity.region, idPrefix: entity.id },
      { region: table.region, idPrefix: table.idPrefix },
    ),
    ...unless(
      'marks',
      { crdt, readonly },
      {
        crdt: Object.entries(table.crdt ?? {}).sort(),
        readonly: [...(table.readonlyFields ?? [])].sort(),
      },
    ),
    ...unless(
      'abilities',
      { owner: entity.owner, can: entity.can ?? {} },
      { owner: table.abilities?.owner, can: table.abilities?.can ?? {} },
    ),
    ...entity.unique
      .map(setOf)
      .filter((set) => !unique.includes(set))
      .map((set): Mismatch => ({ aspect: 'unique', expected: set, actual: undefined })),
    ...unless('read', readOf(entity.read), readOf(table.read)),
    ...visibleFieldMismatches(candidate.visibleField ?? entity.read?.visibleBy, entity, table),
    ...fields.flatMap(([name, field]): Mismatch[] =>
      field.default === undefined ||
      isDeepStrictEqual(literalDefault(table.defaults?.[name]), field.default)
        ? []
        : [
            {
              aspect: 'defaults',
              field: name,
              expected: field.default,
              actual: table.defaults?.[name],
            },
          ],
    ),
    ...fields.flatMap(([name]): Mismatch[] => {
      const value = candidate.valueOf(name)

      if (value === undefined) {
        return [
          { aspect: 'limits', field: name, expected: 'a value of the contract', actual: undefined },
        ]
      }

      const expected = valueLimits(value)
      const actual = readAssert(table.asserts[name], params).limits

      return isDeepStrictEqual(expected, actual)
        ? []
        : [{ aspect: 'limits', field: name, expected, actual }]
    }),
  ]
}
