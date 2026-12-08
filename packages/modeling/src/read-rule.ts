import { TENANT_ROLES } from '@workspace/kernel'

import { isKeyword, isPunct, tokenize } from './tokenizer'

/** Who reads the rows of a tenant table delivered by rows, besides its owner. */
export interface ReadRule {
  /** The roles of the organisation whose members read every row. */
  readonly roles: readonly string[]
  /** The field whose value `organisation` lets every member read the row. */
  readonly visibleBy?: string
}

/** What the read rule of a table is judged against: the table's other annotations and its fields. */
export interface ReadRuleContext {
  readonly region?: string | undefined
  readonly owner?: string | undefined
  readonly serverOwned: boolean
  readonly fields: ReadonlyArray<{
    readonly name: string
    readonly kind: string
    readonly assert?: string | undefined
    readonly default?: string | undefined
  }>
  readonly readonlyFields: readonly string[]
}

const VISIBLE = 'visible:'

/** The two values of a visibility field, the first its default. */
const VISIBILITY_VALUES = ['private', 'organisation'] as const

const isRole = (source: string): boolean => (TENANT_ROLES as readonly string[]).includes(source)

const unquoted = (text: string): string | undefined =>
  /^'[^']*'$/.test(text) ? text.slice(1, -1) : undefined

/**
 * Whether `assert`, as the database prints it, is exactly `$value INSIDE [<a>, <b>]` whose two
 * string members are the visibility values, in either order, with no other clause.
 */
function isVisibilityAssert(assert: string | undefined): boolean {
  if (assert === undefined) {
    return false
  }

  const tokens = tokenize(assert)
  const [value, inside, open, a, comma, b, close] = tokens
  const members = [a, b].map((token) =>
    token?.kind === 'string' ? unquoted(token.text) : undefined,
  )

  return (
    tokens.length === 7 &&
    value?.kind === 'param' &&
    value.text === 'value' &&
    isKeyword(inside, 'INSIDE') &&
    isPunct(open, '[') &&
    isPunct(comma, ',') &&
    isPunct(close, ']') &&
    members.length === VISIBILITY_VALUES.length &&
    VISIBILITY_VALUES.every((member) => members.includes(member))
  )
}

/** The form a read rule's visible field takes, as a table declares it. */
export const VISIBLE_FIELD_FORM = `TYPE string DEFAULT '${VISIBILITY_VALUES[0]}' ASSERT $value IN ['${VISIBILITY_VALUES[0]}', '${VISIBILITY_VALUES[1]}']`

/**
 * Whether a field is in the form a read rule's visible field takes (`VISIBLE_FIELD_FORM`): `kind`
 * is its type (`string`, never `option<string>`), `default` and `assert` as the database prints
 * them. Modeling holds `-- @read visible:<field>` to it, and the parity spec a column the
 * implementation adds early for the field a contract's `read.visibleBy` names.
 */
export function isVisibleFieldForm(field: {
  readonly kind: string
  readonly default?: string | undefined
  readonly assert?: string | undefined
}): boolean {
  return (
    field.kind === 'string' &&
    field.default === `'${VISIBILITY_VALUES[0]}'` &&
    isVisibilityAssert(field.assert)
  )
}

/**
 * The `-- @read <source>[, <source>…]` annotation among a table's own (`own`, the `-- @name value`
 * lines above its DEFINE TABLE, by name): each source is a role of the organisation, whose members
 * read every row, or `visible:<field>`, by which every member reads the rows whose field is
 * `organisation`. The owner is never listed: `-- @owner` already lets it read and manage its own
 * rows. A table with the annotation is delivered by rows. It belongs to a tenant table with an
 * owner, never a server-owned one, and its visible field is a top-level `string` of exactly
 * `private` and `organisation`, `private` by default, that the owner may change (not
 * `-- @readonly`); a role needs no write grant (`-- @can`) to read. Anything else is reported as
 * a problem and the table gets no rule.
 */
export function annotatedReadRule(
  table: string,
  own: ReadonlyMap<string, readonly string[]>,
  context: ReadRuleContext,
  problems: string[],
): ReadRule | undefined {
  const values = own.get('read')

  if (values === undefined) {
    return undefined
  }

  const problem = (text: string): undefined => {
    problems.push(`table ${table}: -- @read ${text}`)

    return undefined
  }

  if (values.length > 1) {
    return problem('is declared twice')
  }

  if (context.region !== 'tenant') {
    return problem('belongs to a tenant table (-- @region tenant)')
  }

  if (context.serverOwned) {
    problems.push(
      `table ${table}: -- @read and -- @server-owned do not go together: the server alone writes a server-owned table`,
    )

    return undefined
  }

  if (context.owner === undefined) {
    return problem('needs -- @owner <field>: the owner reads and manages its own rows')
  }

  const sources = (values[0] ?? '')
    .split(',')
    .map((source) => source.trim())
    .filter((source) => source !== '')

  if (sources.length === 0) {
    return problem('names no source')
  }

  const wrong = sources.find(
    (source) => !isRole(source) && !(source.startsWith(VISIBLE) && source.length > VISIBLE.length),
  )

  if (wrong !== undefined) {
    return problem(
      `${wrong}: a source is a role of the organisation (${TENANT_ROLES.join(', ')}) or ${VISIBLE}<field>; the owner is never listed`,
    )
  }

  const repeated = sources.find((source, index) => sources.indexOf(source) !== index)

  if (repeated !== undefined) {
    return problem(`names ${repeated} twice`)
  }

  const visible = sources.filter((source) => source.startsWith(VISIBLE))

  if (visible.length > 1) {
    return problem(`names more than one ${VISIBLE}<field>`)
  }

  const roles = sources.filter(isRole)
  const visibleBy = visible[0]?.slice(VISIBLE.length)

  if (visibleBy === undefined) {
    return { roles }
  }

  const field = context.fields.find(({ name }) => name === visibleBy)

  if (field === undefined || visibleBy.includes('.') || !isVisibleFieldForm(field)) {
    return problem(`${VISIBLE}${visibleBy} needs ${visibleBy} declared ${VISIBLE_FIELD_FORM}`)
  }

  if (context.readonlyFields.includes(visibleBy)) {
    return problem(
      `${VISIBLE}${visibleBy}: ${visibleBy} is -- @readonly, so the owner could never share the row`,
    )
  }

  return { roles, visibleBy }
}
