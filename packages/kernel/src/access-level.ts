/**
 * How far a member of an organisation may go with one record of a table delivered by rows: not
 * at all, read it, or manage it. The rules are data declared next to each table (`-- @owner`,
 * `-- @read` in the schema, emitted by the modeling stage into the replica schema), and this one
 * function reads them: the gateway asks it which rows each device receives, so a rule is never
 * restated anywhere else. The level is the highest any source gives, and a source only ever adds:
 * the record's owner manages it, a role the read rule lists reads every record, and a visibility
 * field set to `organisation` lets every member read that record.
 */

import { type Member, ownerKeyOf, type TableAbilities, type TenantRole } from './ability'

export const LEVELS = ['none', 'read', 'manage'] as const

export type Level = (typeof LEVELS)[number]

/** The values of a visibility field, its default first: only its author and the admins see it. */
export const VISIBILITIES = ['private', 'organisation'] as const

export type Visibility = (typeof VISIBILITIES)[number]

/** Who reads the rows of a table delivered by rows, besides the owner of each row. */
export interface ReadRule {
  /** The roles of the organisation whose members read every row. */
  readonly roles: readonly TenantRole[]
  /** The field whose value `organisation` lets every member read the row. */
  readonly visibleBy?: string
}

/** A table's rules of access: who owns a record and acts on it, and who reads its rows. */
export interface AccessRules extends TableAbilities {
  readonly read?: ReadRule
}

const ORGANISATION: Visibility = 'organisation'

/** Whether `level` reaches `wanted` in the order none, read, manage. */
export function atLeast(level: Level, wanted: Level): boolean {
  return LEVELS.indexOf(level) >= LEVELS.indexOf(wanted)
}

/**
 * The member's level on `record` (as it is, or as it will be for a create) of a table with
 * `rules`: the highest any of its sources gives, `none` when none holds or the table has no rules.
 */
export function levelOf(
  member: Member,
  rules: AccessRules | undefined,
  record?: Readonly<Record<string, unknown>>,
): Level {
  if (rules === undefined) {
    return 'none'
  }

  if (rules.owner !== undefined && ownerKeyOf(record?.[rules.owner]) === member.id) {
    return 'manage'
  }

  const read = rules.read

  if (read?.roles.includes(member.role) === true) {
    return 'read'
  }

  if (read?.visibleBy !== undefined && record?.[read.visibleBy] === ORGANISATION) {
    return 'read'
  }

  return 'none'
}
