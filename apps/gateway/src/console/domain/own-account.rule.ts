import type { IdentityId } from '@workspace/ids'

/**
 * Whether `identity` is the operator's own account, which a ban, a sign-out, a reset of the second
 * factor and a removal refuse (the platform's `not-own-account`): its own devices page signs it
 * out, its own settings turn its factor off, its own deletion removes it.
 */
export const isOwnAccount = (operator: IdentityId, identity: IdentityId): boolean =>
  operator === identity
