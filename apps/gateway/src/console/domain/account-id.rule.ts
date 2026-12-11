import { type IdentityId, idSchemas } from '@workspace/ids'

/**
 * The account an id names, or none for a text of another form than the ids the platform issues
 * for accounts: such a text names no account.
 */
export function accountIdOf(id: string): IdentityId | undefined {
  const identity = idSchemas.identity.schema.safeParse(id)

  return identity.success ? identity.data : undefined
}
