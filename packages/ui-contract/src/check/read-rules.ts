/**
 * The read rule of each entity delivered by rows (`x-perch.read`), held to what modeling takes
 * from the schema's `-- @read`, so a business commit on the trunk, where only `contract:check`
 * runs over the model, is refused the forms the schema could never mirror: a rule on an entity
 * outside the organisation's region or with no owner; no source; a role no member of an
 * organisation holds (`guest`, `identity`) or a role twice; a visible field that is not a string
 * of exactly `private` and `organisation`, `private` by default, or that is read-only. A role
 * needs no write grant to read. Each problem is at its place in the model.
 */

import { GUEST, IDENTITY, VISIBILITY_DEFAULT, VISIBILITY_FIELD_VALUES } from '../anchors'
import { jsonPath, MODEL_FILE, type ModelEntity, type ModelField, type Problem } from '../files'

import type { Contract } from './contract'

/** The form a visible field is declared in, as a refusal shows it. */
const VISIBLE_FORM = `{ "type": "string", "enum": [${VISIBILITY_FIELD_VALUES.map((value) => `"${value}"`).join(', ')}], "default": "${VISIBILITY_DEFAULT}", "x-perch": { "crdt": "none" } }`

const isVisibilityField = (field: ModelField | undefined): boolean =>
  field?.type === 'string' &&
  field.default === VISIBILITY_DEFAULT &&
  field.enum?.length === VISIBILITY_FIELD_VALUES.length &&
  VISIBILITY_FIELD_VALUES.every((value) => field.enum?.includes(value))

function entityProblems(entity: ModelEntity): Problem[] {
  const { read } = entity

  if (read === undefined) {
    return []
  }

  const at = (...path: PropertyKey[]) =>
    jsonPath(['$defs', entity.name, 'x-perch', 'read', ...path])
  const problem = (path: string, message: string): Problem => ({
    file: MODEL_FILE,
    message: `${path}: ${message}`,
  })

  if (entity.region !== 'tenant') {
    return [
      problem(at(), "a read rule belongs to an entity of the organisation's region: region tenant"),
    ]
  }

  if (entity.owner === undefined) {
    return [
      problem(
        at(),
        'a read rule needs owner, the field naming the owner, who reads and manages its own entries',
      ),
    ]
  }

  if (read.roles.length === 0 && read.visibleBy === undefined) {
    return [problem(at(), 'names no source: list a role under roles, or a field under visibleBy')]
  }

  const { visibleBy } = read
  const field = visibleBy === undefined ? undefined : entity.fields[visibleBy]

  return [
    ...read.roles.flatMap((role, index) => [
      ...(role === GUEST || role === IDENTITY
        ? [
            problem(
              at('roles'),
              `read.roles names "${role}", which no member of an organisation holds: name an organisation's role`,
            ),
          ]
        : []),
      ...(read.roles.indexOf(role) !== index
        ? [problem(at('roles'), `read.roles names "${role}" twice`)]
        : []),
    ]),
    ...(visibleBy === undefined
      ? []
      : !isVisibilityField(field)
        ? [
            problem(
              at('visibleBy'),
              `read.visibleBy names "${visibleBy}": declare it as ${VISIBLE_FORM}`,
            ),
          ]
        : field?.readonly === true
          ? [
              problem(
                at('visibleBy'),
                `read.visibleBy names "${visibleBy}", which is x-perch.readonly: the owner could never share the entry`,
              ),
            ]
          : []),
  ]
}

export const readRuleProblems = ({ model }: Contract): Problem[] =>
  Object.values(model.entities).flatMap(entityProblems)
