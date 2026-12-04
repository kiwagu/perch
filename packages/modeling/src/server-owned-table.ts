/** A table whose records only the server creates, changes and deletes, but for the fields it leaves to devices. */
export interface ServerOwnedTable {
  /** The fields a device may still set, change or remove in a record that exists. */
  readonly deviceFields: readonly string[]
}

/**
 * The `-- @server-owned` annotation among a table's own (`own`, the `-- @name value` lines above
 * its DEFINE TABLE, by name): one line, whose value lists
 * the fields devices may still set, comma-separated (`-- @server-owned read_at`), or none. The
 * gateway then refuses a device batch that creates or deletes such a record, replaces its map or
 * changes any other field, while the server's own writes go on as for any table. The annotation
 * belongs to a replicated table (one that declares `-- @region`) and leaves top-level fields the table defines, none of them
 * `-- @readonly` (a field devices may not change once set); anything else is reported as a
 * problem and the table is not marked.
 */
export function annotatedServerOwned(
  table: string,
  own: ReadonlyMap<string, readonly string[]>,
  rawFields: ReadonlyArray<{ readonly name: string }>,
  readonlyFields: readonly string[],
  problems: string[],
): ServerOwnedTable | undefined {
  const values = own.get('server-owned')

  if (values === undefined) {
    return undefined
  }

  const problem = (text: string): undefined => {
    problems.push(`table ${table}: -- @server-owned ${text}`)

    return undefined
  }

  if (!own.has('region')) {
    return problem('needs a replicated table (-- @region)')
  }

  if (values.length > 1) {
    return problem('is declared twice')
  }

  const named = (values[0] ?? '')
    .split(',')
    .map((field) => field.trim())
    .filter((field) => field !== '')
  const before = problems.length

  named.forEach((field, index) => {
    if (field.includes('.') || field.includes('*')) {
      problem(`leaves top-level fields to devices only, got ${field}`)
    } else if (!rawFields.some((raw) => raw.name === field)) {
      problem(`names ${field}, which is not a field of the table`)
    } else if (named.indexOf(field) !== index) {
      problem(`names ${field} twice`)
    } else if (readonlyFields.includes(field)) {
      problem(`leaves ${field} to devices, which -- @readonly keeps from changing`)
    }
  })

  return problems.length === before ? { deviceFields: named } : undefined
}
