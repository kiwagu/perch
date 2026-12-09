import { ACTIONS, type Scope, type TableAbilities, TENANT_ROLES } from '@workspace/kernel'

const isRole = (value: string): value is (typeof TENANT_ROLES)[number] =>
  (TENANT_ROLES as readonly string[]).includes(value)

const isAction = (value: string): value is (typeof ACTIONS)[number] =>
  (ACTIONS as readonly string[]).includes(value)

/**
 * The `-- @owner` field and the `-- @can <role> <actions>` lines of a table, or their problems.
 * `region` is the table's region when it is one modeling knows.
 */
export function parseAbilities(
  table: string,
  own: ReadonlyMap<string, readonly string[]>,
  rawFields: ReadonlyArray<{ readonly name: string; readonly kind: string }>,
  region: string | undefined,
  serverOnly: boolean,
  problems: string[],
): TableAbilities | undefined {
  const owner = own.get('owner')?.[0]
  const lines = own.get('can') ?? []

  if (owner === undefined && lines.length === 0) {
    return undefined
  }

  if (serverOnly) {
    problems.push(
      `table ${table}: @owner and @can belong to a replicated table, not to -- @replicate none`,
    )

    return undefined
  }

  // Only an organisation's records are shared by members; a private or public table has none.
  if (region !== undefined && region !== 'tenant') {
    problems.push(
      `table ${table}: @owner and @can belong to a tenant table; ${region} tables declare none`,
    )

    return undefined
  }

  if (
    owner !== undefined &&
    rawFields.find((field) => field.name === owner)?.kind !== 'record<member>'
  ) {
    problems.push(`table ${table}: -- @owner ${owner} must name a record<member> field`)
  }

  const can: Record<string, Record<string, Scope>> = {}

  for (const line of lines) {
    const match = /^(\w+)\s+(.+)$/.exec(line)
    const role = match?.[1]
    const list = match?.[2]

    if (!role || !list || !isRole(role)) {
      problems.push(
        `table ${table}: -- @can needs "<member|admin> <action>[:own], …", got "${line}"`,
      )

      continue
    }

    if (can[role]) {
      problems.push(`table ${table}: -- @can ${role} is declared twice`)

      continue
    }

    const scopes: Record<string, Scope> = {}

    for (const item of list
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean)) {
      const [action, scope, ...rest] = item.split(':')

      if (
        !action ||
        !isAction(action) ||
        rest.length > 0 ||
        (scope !== undefined && scope !== 'own')
      ) {
        problems.push(`table ${table}: -- @can ${role}: unknown action "${item}"`)
      } else if (scope === 'own' && action === 'create') {
        problems.push(
          `table ${table}: -- @can ${role}: create:own is not allowed, a created record is owned by its author`,
        )
      } else if (scope === 'own' && owner === undefined) {
        problems.push(`table ${table}: -- @can ${role}: ${item} needs -- @owner <field>`)
      } else {
        scopes[action] = scope === 'own' ? 'own' : 'any'
      }
    }

    can[role] = scopes
  }

  return { ...(owner !== undefined ? { owner } : {}), can }
}
