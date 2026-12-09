/**
 * The entities a branch's model declares before the schema stores them, for the spec that holds
 * the schema to the model. On a branch the pre-commit hook sets `CONTRACT_AHEAD=1` and names the
 * branch's merge base with `main` (`CONTRACT_AHEAD_BASE`): a business commit may declare an entity
 * before its table, so an entity the model declares now and did not declare at the base waits
 * while the schema lacks the table the model names for it, as the gateway's routes wait for an
 * action declared ahead of them. Once the implementation adds that table, the entity is held like
 * any other, and an entity the base declared never waits. On `main` and in `bun run check` (no
 * ahead mode) none waits: every entity is stored by its table.
 *
 * An entity the base declared is held the same way to the table that stores it: in the ahead
 * mode, a table that does not match the entity as the model declares it now passes when it
 * matches it exactly as the base declared it (`heldCandidates`), so a business commit may give an
 * existing entity a read rule, a field or other abilities before the implementation changes its
 * table, while a table that also differs from the base in anything else still fails.
 */

import { contractAt } from '@workspace/ui-contract'

import { type Candidate, candidateOf, type Mismatch } from '../entity-parity'

/** An entity of the model, by its name and the table the model says stores it. */
export interface DeclaredEntity {
  readonly name: string
  readonly table: string
}

export interface EntitiesAheadInput {
  /** The entities the model declares now. */
  readonly declared: readonly DeclaredEntity[]
  /** The tables the schema defines now, by name. */
  readonly stored: ReadonlySet<string>
  /** The repository whose base the hook names. */
  readonly root: string
  /** The variables of the spec's process, `process.env`. */
  readonly env: Readonly<Record<string, string | undefined>>
}

/**
 * The names of the entities of `declared` that wait for their tables: in the ahead mode with a
 * base named, those the model at the branch's base does not declare and whose table the schema
 * does not define yet; none otherwise. A base whose commit has no contract declared none of them;
 * a base that names no commit, or whose contract does not load, throws.
 */
/** The base the hook names, in the ahead mode; none outside it or with no base named. */
function aheadBase(env: Readonly<Record<string, string | undefined>>): string | undefined {
  const base = env['CONTRACT_AHEAD_BASE']

  return env['CONTRACT_AHEAD'] !== '1' || base === undefined || base === '' ? undefined : base
}

export function entitiesAhead({
  declared,
  stored,
  root,
  env,
}: EntitiesAheadInput): ReadonlySet<string> {
  const base = aheadBase(env)

  if (base === undefined) {
    return new Set()
  }

  const atBase = contractAt(base, root)
  const before = new Set('missing' in atBase ? [] : Object.keys(atBase.model.entities))

  return new Set(
    declared
      .filter((entity) => !before.has(entity.name) && !stored.has(entity.table))
      .map((entity) => entity.name),
  )
}

/**
 * The candidates of the base's contract, by entity name, read once: in the ahead mode with a base
 * named, each entity as the base declares it; none outside it, or when the base has no contract.
 * A base that names no commit, or whose contract does not load, throws.
 */
export function baseCandidates(
  root: string,
  env: Readonly<Record<string, string | undefined>>,
): (name: string) => Candidate | undefined {
  const base = aheadBase(env)

  if (base === undefined) {
    return () => undefined
  }

  const atBase = contractAt(base, root)

  return 'missing' in atBase ? () => undefined : (name) => candidateOf(atBase, name)
}

export interface HeldCandidatesInput {
  /** The entities the schema is held to, as the current contract declares them. */
  readonly current: readonly Candidate[]
  /** The same entity as the branch's base declares it (`baseCandidates`). */
  readonly baseOf: (name: string) => Candidate | undefined
  /** How the table that stores a candidate's entity differs from it. */
  readonly mismatchesOf: (candidate: Candidate) => readonly Mismatch[]
  /** The variables of the spec's process, `process.env`. */
  readonly env: Readonly<Record<string, string | undefined>>
}

/**
 * The base's candidate extended by each field the current one declares, the base's lacks and the
 * table already has, that field held to the current contract: a column the implementation adds
 * early is held to the contract that asks for it, never left unchecked; the one the current read
 * rule names visible, to the form modeling takes for it (`visibleField`).
 */
function extended(
  base: Candidate,
  current: Candidate,
  mismatchesOf: HeldCandidatesInput['mismatchesOf'],
): Candidate {
  const added = Object.keys(current.entity.fields).filter((field) => !(field in base.entity.fields))
  const visible = current.entity.read?.visibleBy
  const withAll = (fields: readonly string[]): Candidate => ({
    entity: {
      ...base.entity,
      fields: {
        ...base.entity.fields,
        ...Object.fromEntries(
          fields.flatMap((field) => {
            const declared = current.entity.fields[field]

            return declared === undefined ? [] : [[field, declared]]
          }),
        ),
      },
    },
    valueOf: (field) => (fields.includes(field) ? current : base).valueOf(field),
    ...(visible !== undefined && fields.includes(visible) ? { visibleField: visible } : {}),
  })
  const absent = new Set(
    mismatchesOf(withAll(added)).flatMap(({ aspect, field }) =>
      aspect === 'fields' && field !== undefined ? [field] : [],
    ),
  )

  return withAll(added.filter((field) => !absent.has(field)))
}

/**
 * Per entity of `current`, by name, the candidate its table is held to: the current one; or, only
 * in the ahead mode with a base named, when the table does not match it, the base's candidate of
 * that name (extended by the current fields the table already has) if the table matches that one
 * exactly. A table that matches neither is held to the current candidate, and fails. On `main`
 * and in `bun run check` (no ahead mode) every table is held to the current contract.
 */
export function heldCandidates({
  current,
  baseOf,
  mismatchesOf,
  env,
}: HeldCandidatesInput): ReadonlyMap<string, Candidate> {
  const ahead = aheadBase(env) !== undefined

  return new Map(
    current.map((candidate) => {
      const name = candidate.entity.name

      if (!ahead || mismatchesOf(candidate).length === 0) {
        return [name, candidate]
      }

      const base = baseOf(name)
      const lagging = base === undefined ? undefined : extended(base, candidate, mismatchesOf)

      return [
        name,
        lagging !== undefined && mismatchesOf(lagging).length === 0 ? lagging : candidate,
      ]
    }),
  )
}
