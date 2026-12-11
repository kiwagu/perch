import { readFileSync } from 'node:fs'

import { ResultAsync } from 'neverthrow'

import { type DataError, openLocalDb } from '@workspace/data'
import { nodeEngines } from '@workspace/data/engines/node'
import type { TableAbilities } from '@workspace/kernel'

import { annotatedReadRule, type ReadRule } from './read-rule'
import { annotatedReadonlyFields } from './readonly-fields'
import { rowColumnsOf, rowColumnsProblems } from './row-columns'
import { type ParamInfo, schemaParams } from './schema-params'
import { annotatedServerOwned, type ServerOwnedTable } from './server-owned-table'
import { parseAbilities } from './table-abilities'
import { fieldAsserts, fieldDefaults, type TableIndex, tableIndexes } from './table-constraints'
import { type FieldType, parseTypeString } from './type-string'

export type RegionName = 'private' | 'public' | 'tenant'

export type CrdtKind = 'text' | 'list' | 'counter'

export interface TableModel {
  readonly fields: Readonly<Record<string, FieldType>>
  /** The `ASSERT` clause of each field that has one, by field name (a nested field's name is dotted). */
  readonly asserts: Readonly<Record<string, string>>
  /** Each index of the table by name. */
  readonly indexes: Readonly<Record<string, TableIndex>>
  readonly relation?: { readonly in: readonly string[]; readonly out: readonly string[] }
  readonly region?: RegionName
  readonly replicate?: 'none'
  readonly idPrefix?: string
  readonly crdt?: Readonly<Record<string, CrdtKind>>
  /** The fields a device sets only when it creates the record (`-- @readonly`). */
  readonly readonlyFields?: readonly string[]
  readonly serverOwned?: ServerOwnedTable
  readonly abilities?: TableAbilities
  /** Who reads the rows besides the owner (`-- @read`): the table is delivered by rows. */
  readonly read?: ReadRule
  /** The `DEFAULT` of each top-level field that has one, as the database prints it, by field name. */
  readonly defaults?: Readonly<Record<string, string>>
}

export interface SchemaModel {
  readonly tables: Readonly<Record<string, TableModel>>
}

/** What `INFO FOR DB STRUCTURE` and `INFO FOR TABLE <t> STRUCTURE` report, reduced to what modeling reads. */
export interface StructureInfo {
  readonly db: {
    readonly params: readonly ParamInfo[]
    readonly tables: ReadonlyArray<{
      readonly name: string
      readonly kind: {
        readonly kind: string
        readonly in?: readonly string[]
        readonly out?: readonly string[]
      }
    }>
  }
  readonly tables: Readonly<
    Record<
      string,
      {
        readonly fields: ReadonlyArray<{
          readonly name: string
          readonly kind: string
          readonly assert?: string
          readonly default?: string
        }>
        readonly indexes: ReadonlyArray<{
          readonly name: string
          readonly cols: readonly string[]
          readonly index: string
        }>
      }
    >
  >
}

export interface SchemaResult {
  readonly model: SchemaModel
  /** Each parameter the schema defines (`DEFINE PARAM`) by name, with the value the database holds. */
  readonly params: Readonly<Record<string, string>>
  readonly problems: readonly string[]
}

const REGIONS: ReadonlySet<string> = new Set(['private', 'public', 'tenant'])

const CRDT_KINDS: ReadonlySet<string> = new Set(['text', 'list', 'counter'])

const DEFINE_TABLE = /^DEFINE\s+TABLE\s+(?:OVERWRITE\s+|IF\s+NOT\s+EXISTS\s+)?(\w+)/i

const DEFINE_FIELD =
  /^DEFINE\s+FIELD\s+(?:OVERWRITE\s+|IF\s+NOT\s+EXISTS\s+)?([\w.*]+)\s+ON\s+(?:TABLE\s+)?(\w+)/i

interface Annotations {
  readonly tables: Map<string, Map<string, readonly string[]>>
  readonly fields: Map<string, Map<string, readonly string[]>>
}

/** Reads the `-- @name value` lines directly above each DEFINE TABLE and DEFINE FIELD; a name may repeat. */
function readAnnotations(schemaText: string): Annotations {
  const tables = new Map<string, Map<string, readonly string[]>>()
  const fields = new Map<string, Map<string, readonly string[]>>()
  let pending = new Map<string, string[]>()

  for (const raw of schemaText.split('\n')) {
    const line = raw.trim()
    const annotation = /^--\s*@(\w+(?:-\w+)*)\s*(.*)$/.exec(line)

    if (annotation) {
      const name = annotation[1] ?? ''
      const values = pending.get(name) ?? []

      values.push((annotation[2] ?? '').trim())
      pending.set(name, values)

      continue
    }

    if (line.startsWith('--')) {
      continue
    }

    const table = DEFINE_TABLE.exec(line)
    const field = DEFINE_FIELD.exec(line)

    if (table?.[1]) {
      tables.set(table[1], pending)
    } else if (field?.[1] && field[2]) {
      fields.set(`${field[2]}.${field[1]}`, pending)
    }

    pending = new Map()
  }

  return { tables, fields }
}

const first = (own: ReadonlyMap<string, readonly string[]>, name: string): string | undefined =>
  own.get(name)?.[0]

type MutableObject = { kind: 'object'; fields: Record<string, FieldType> }

function objectOf(type: FieldType | undefined): MutableObject | undefined {
  const inner = type?.kind === 'option' ? type.inner : type

  return inner?.kind === 'object' ? (inner as MutableObject) : undefined
}

function buildFields(
  fields: ReadonlyArray<{ readonly name: string; readonly kind: string }>,
): Record<string, FieldType> {
  const top: Record<string, FieldType> = {}
  const ordered = [...fields]
    .filter((field) => !field.name.includes('*'))
    .sort((left, right) => left.name.split('.').length - right.name.split('.').length)

  for (const field of ordered) {
    const path = field.name.split('.')
    const leaf = path.pop() ?? field.name
    let container: Record<string, FieldType> | undefined = top

    for (const segment of path) {
      container = container ? objectOf(container[segment])?.fields : undefined
    }

    if (container) {
      container[leaf] = parseTypeString(field.kind)
    }
  }

  return top
}

function crdtProblem(
  table: string,
  field: string,
  kind: string,
  raw: string | undefined,
): string | undefined {
  const type = raw === undefined ? undefined : parseTypeString(raw)
  const inner = type?.kind === 'option' ? type.inner : type
  const fits =
    (kind === 'text' && inner?.kind === 'scalar' && inner.name === 'string') ||
    (kind === 'list' && inner?.kind === 'array') ||
    (kind === 'counter' &&
      inner?.kind === 'scalar' &&
      ['int', 'float', 'number'].includes(inner.name))
  const expected = kind === 'text' ? 'a string' : kind === 'list' ? 'an array' : 'a number'

  return fits
    ? undefined
    : `table ${table}: field ${field} is ${raw ?? 'undefined'}, a @crdt ${kind} field must be ${expected}`
}

/** Builds the schema model from the database structure and the annotations in the schema text. */
export function parseStructure(info: StructureInfo, schemaText: string): SchemaResult {
  const annotations = readAnnotations(schemaText)
  const problems: string[] = []
  const tables: Record<string, TableModel> = {}

  for (const { name, kind } of info.db.tables) {
    const own = annotations.tables.get(name) ?? new Map<string, readonly string[]>()
    const region = first(own, 'region')
    const replicate = first(own, 'replicate')
    const idPrefix = first(own, 'id')
    const rawFields = info.tables[name]?.fields ?? []
    const rawIndexes = info.tables[name]?.indexes ?? []
    const crdt: Record<string, CrdtKind> = {}

    if (
      (region === undefined) === (replicate === undefined) ||
      (replicate !== undefined && replicate !== 'none')
    ) {
      problems.push(
        `table ${name}: declare exactly one of -- @region <private|public|tenant> or -- @replicate none`,
      )
    } else if (region !== undefined && !REGIONS.has(region)) {
      problems.push(`table ${name}: unknown region ${region}`)
    } else if (region !== undefined && !idPrefix) {
      problems.push(`table ${name}: a replicated table needs -- @id <prefix>`)
    }

    for (const field of rawFields) {
      const fieldKind = annotations.fields.get(`${name}.${field.name}`)?.get('crdt')?.[0]

      if (fieldKind === undefined) {
        continue
      }

      const problem = CRDT_KINDS.has(fieldKind)
        ? crdtProblem(name, field.name, fieldKind, field.kind)
        : `table ${name}: field ${field.name} has unknown @crdt ${fieldKind}`

      if (problem) {
        problems.push(problem)
      } else {
        crdt[field.name] = fieldKind as CrdtKind
      }
    }

    const readonlyFields = annotatedReadonlyFields(
      name,
      rawFields,
      annotations.fields,
      region !== undefined,
      problems,
    )
    const serverOwned = annotatedServerOwned(name, own, rawFields, readonlyFields, problems)
    const knownRegion = region !== undefined && REGIONS.has(region) ? region : undefined
    const abilities = parseAbilities(
      name,
      own,
      rawFields,
      knownRegion,
      replicate === 'none',
      problems,
    )
    const read = annotatedReadRule(
      name,
      own,
      {
        region,
        owner: first(own, 'owner'),
        serverOwned: own.has('server-owned'),
        fields: rawFields,
        readonlyFields,
      },
      problems,
    )
    const defaults = fieldDefaults(rawFields)
    const rows = read && idPrefix ? rowColumnsOf(idPrefix, crdt) : undefined

    if (rows) {
      problems.push(...rowColumnsProblems(name, rows, rawFields))
    }

    tables[name] = {
      fields: buildFields(rawFields),
      asserts: fieldAsserts(rawFields),
      indexes: tableIndexes(rawIndexes),
      ...(kind.kind === 'RELATION' ? { relation: { in: kind.in ?? [], out: kind.out ?? [] } } : {}),
      ...(region !== undefined && REGIONS.has(region) ? { region: region as RegionName } : {}),
      ...(replicate === 'none' ? { replicate: 'none' as const } : {}),
      ...(idPrefix ? { idPrefix } : {}),
      ...(Object.keys(crdt).length > 0 ? { crdt } : {}),
      ...(readonlyFields.length > 0 ? { readonlyFields } : {}),
      ...(serverOwned ? { serverOwned } : {}),
      ...(abilities ? { abilities } : {}),
      ...(read ? { read } : {}),
      ...(Object.keys(defaults).length > 0 ? { defaults } : {}),
    }
  }

  return { model: { tables }, params: schemaParams(info.db.params, schemaText), problems }
}

const read = (name: string): string =>
  readFileSync(new URL(`./surql/${name}`, import.meta.url), 'utf8')

/** Applies the schema to an embedded in-memory database and reads its structure back. */
export function loadSchemaModel(schemaText: string): ResultAsync<SchemaResult, DataError> {
  return openLocalDb({
    engines: nodeEngines(),
    url: 'mem://',
    namespace: 'modeling',
    database: 'modeling',
    schema: schemaText,
  }).andThen((local) => {
    const load = async (): Promise<SchemaResult> => {
      try {
        const [db] = (await local.db.query(read('info-db.surql'))) as [StructureInfo['db']]
        const tables: Record<string, StructureInfo['tables'][string]> = {}

        for (const table of db.tables) {
          const [info] = (await local.db.query(read('info-table.surql'), {
            table: table.name,
          })) as [StructureInfo['tables'][string]]

          tables[table.name] = info
        }

        return parseStructure({ db, tables }, schemaText)
      } finally {
        await local.close()
      }
    }

    return ResultAsync.fromPromise(load(), (cause) => ({
      code: 'data:QUERY_FAILED' as const,
      message: 'could not read the schema structure',
      cause,
    }))
  })
}
