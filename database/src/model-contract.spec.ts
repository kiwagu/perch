/**
 * The schema held to the model: each entity of `contract/domain/model.schema.json` is stored by
 * a table of the schema, which has its fields, its region, id prefix, crdt and read-only fields,
 * its owner and abilities, its unique sets, its read rule (`-- @read`) and the defaults the model
 * declares, and whose `ASSERT` of each field states the limits the model states, no more and no
 * less (`entity-parity.ts`). Synced writes rely on those asserts, so a limit only the model knows
 * lets a device write what the gateway then refuses.
 *
 * The schema is read as the database itself reports it (an embedded database applies it), so an
 * assert is read as the database prints it: `IN` comes back as `INSIDE`, a field that may be
 * `NONE` has the guard `$value = NONE OR ...`, and the clauses of an `AND` are joined on one line,
 * and a length bound that names a parameter is read for the number the parameter holds.
 *
 * Each entity's limits are those its own contract resolves for its fields (`resolveValue`, as
 * every reader of the contract does, a default length included); on `main` they equal the
 * kernel's generated values, which the values spec holds there, and the schema's length
 * parameters are generated from those values (`lengthBoundProblems`). On a branch
 * (`CONTRACT_AHEAD=1`) an entity the model declares now and did not declare at the branch's merge
 * base waits while the schema lacks the table the model names for it (`entities-ahead.ts`), and is
 * held once that table exists; an entity the base declared is held to the base's form of it, with
 * its own limits, while its table still matches that exactly, so a business commit may change an
 * existing entity before its table, and any other difference still fails. On `main` and in
 * `bun run check` every entity is held to the current contract.
 */

import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { readSchema, type SchemaDatabase } from '@workspace/data/schema-files'
import { CONTRACT_VALUES } from '@workspace/kernel'
import { loadSchemaModel, type TableModel } from '@workspace/modeling'
import { loadContract, type ResolvedValue } from '@workspace/ui-contract'

import { baseCandidates, entitiesAhead, heldCandidates } from './__fixtures__/entities-ahead'
import { readAssert } from './assert-limits'
import {
  type Candidate,
  candidateOf,
  candidateValues,
  entityMismatches,
  type ParityAspect,
  valueLimits,
} from './entity-parity'
import { lengthBoundProblems } from './length-bounds'

const ROOT = join(import.meta.dirname, '../..')

const DATABASES: readonly SchemaDatabase[] = ['directory', 'tenant']

/** The contract's values by name: every value of the platform and each field as `<entity>.<field>`. */
const VALUES: Readonly<Record<string, ResolvedValue>> = CONTRACT_VALUES

/**
 * The columns that hold no contract value, so write their length bound as a number: the id a
 * browser mints for itself and the label it describes itself with, neither a field of the model
 * nor a value of the platform. A column that holds a contract value names its parameter
 * (`$<value>_max_length`) instead; this list does not grow for it.
 */
const NO_CONTRACT_VALUE = ['device_session.device', 'device_session.label']

/**
 * The columns that hold a value of the platform, not a field of the model, so no entity holds them:
 * the schema's own column and the value it is held to.
 */
const PLATFORM_VALUE_COLUMNS = [
  { table: 'tenant', column: 'key', value: 'organisation-key' },
  { table: 'tenant', column: 'name', value: 'organisation-name' },
]

interface Schema {
  /** Every table of every database's schema by name, each as its database reports it. */
  readonly tables: ReadonlyMap<string, TableModel>
  /** The parameters the schema defines by name, each with the text the database holds. */
  readonly params: Readonly<Record<string, string>>
}

async function loadSchema(): Promise<Schema> {
  const tables = new Map<string, TableModel>()
  const allParams: Record<string, string> = {}

  for (const database of DATABASES) {
    const { model, params } = (await loadSchemaModel(readSchema(database)))._unsafeUnwrap()

    for (const [name, table] of Object.entries(model.tables)) {
      tables.set(name, table)
    }

    Object.assign(allParams, params)
  }

  return { tables, params: allParams }
}

const { contract, problems: loadProblems } = loadContract(ROOT)

if (contract === undefined) {
  throw new Error(`the contract does not load: ${JSON.stringify(loadProblems)}`)
}

const schema = loadSchema()
const schemaNow = await schema

/** The entities a business commit of the branch declared before their tables, while none exists. */
const waiting = entitiesAhead({
  declared: Object.values(contract.model.entities),
  stored: new Set((await schema).tables.keys()),
  root: ROOT,
  env: process.env,
})

/**
 * Each entity the schema is held to: as the current contract declares it, or, in the ahead mode,
 * as the branch's base declared it while its table still matches that exactly (`heldCandidates`).
 */
const candidates: readonly Candidate[] = [
  ...heldCandidates({
    current: Object.keys(contract.model.entities)
      .filter((name) => !waiting.has(name))
      .flatMap((name) => candidateOf(contract, name) ?? []),
    baseOf: baseCandidates(ROOT, process.env),
    mismatchesOf: (held) =>
      entityMismatches(held, schemaNow.tables.get(held.entity.table), schemaNow.params),
    env: process.env,
  }).values(),
]

async function tableOf(name: string): Promise<TableModel> {
  const table = (await schema).tables.get(name)

  if (table === undefined) {
    throw new Error(`no database of the schema defines the table ${name}`)
  }

  return table
}

describe('the model', () => {
  it('names the entities the schema is held to', () => {
    expect(candidates.length).toBeGreaterThan(0)
  })
})

/** The mismatches of the entity's table, of one aspect and, given, of one field. */
async function mismatchesOf(held: Candidate, aspect: ParityAspect, field?: string) {
  const { tables, params } = await schema

  return entityMismatches(held, tables.get(held.entity.table), params).filter(
    (mismatch) => mismatch.aspect === aspect && (field === undefined || mismatch.field === field),
  )
}

describe.each(candidates.map((held) => ({ name: held.entity.name, held })))(
  'entity $name',
  ({ held }) => {
    it('is stored by the table the model names', async () => {
      expect(await tableOf(held.entity.table)).toBeDefined()
    })

    it('has every field of the model as a field of the table', async () => {
      expect(await mismatchesOf(held, 'fields')).toEqual([])
    })

    it('lives in the region and under the id prefix the model gives', async () => {
      expect(await mismatchesOf(held, 'place')).toEqual([])
    })

    it('marks the fields the model marks: crdt and read-only', async () => {
      expect(await mismatchesOf(held, 'marks')).toEqual([])
    })

    it('has the owner and the abilities the model gives', async () => {
      expect(await mismatchesOf(held, 'abilities')).toEqual([])
    })

    it('holds each unique set of the model as a unique index', async () => {
      expect(await mismatchesOf(held, 'unique')).toEqual([])
    })

    it('has the read rule the model gives', async () => {
      expect(await mismatchesOf(held, 'read')).toEqual([])
    })

    it('states each default the model declares as its DEFAULT', async () => {
      expect(await mismatchesOf(held, 'defaults')).toEqual([])
    })

    describe.each(Object.keys(held.entity.fields))('field %s', (name) => {
      it("has the limits of the contract's value of the field as its assert", async () => {
        expect(await mismatchesOf(held, 'limits', name)).toEqual([])
      })
    })
  },
)

describe('the length bounds of the schema', () => {
  it("name the parameters of the contract's values, but on the columns that hold none", async () => {
    const { tables, params } = await schema

    expect(
      lengthBoundProblems({
        tables,
        params,
        values: { ...VALUES, ...candidateValues(candidates) },
        literal: NO_CONTRACT_VALUE,
      }),
    ).toEqual([])
  })

  it.each(PLATFORM_VALUE_COLUMNS)(
    'holds $table $column to the limits of the platform value $value',
    async ({ table, column, value }) => {
      const found = VALUES[value]

      if (found === undefined) {
        throw new Error(`the contract's values have none named ${value}`)
      }

      expect(
        readAssert((await tableOf(table)).asserts[column], (await schema).params).limits,
      ).toEqual(valueLimits(found))
    },
  )
})
