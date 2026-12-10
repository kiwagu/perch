import { ORPCError, os } from '@orpc/server'

import { CONTRACT_ROLES, ExceptionBase } from '@workspace/kernel'
import type { PlatformRoleMeta } from '@workspace/rpc'

import type { RpcContext } from './context'

/** A procedure whose meta names a role the gate cannot judge: the contract check keeps it out. */
class RoleGateException extends ExceptionBase {
  readonly code = 'gateway:ROLE_UNJUDGED'
}

/**
 * Refuses a caller who lacks a role the procedure's meta names (`roles`) `not-operator`, from the
 * platform roles the session middleware read with this call's session. It judges the platform's
 * `operator` role alone.
 */
export const roleGate = os
  .$meta<PlatformRoleMeta>({ roles: [] })
  .$context<RpcContext>()
  .middleware(async ({ context, next, procedure }) => {
    for (const role of procedure['~orpc'].meta.roles) {
      if (role !== CONTRACT_ROLES.operator) {
        throw new RoleGateException(`no gate judges the role ${role}`)
      }

      if (!context.caller.roles.includes(role)) {
        throw new ORPCError('not-operator', {
          status: 403,
          message: 'not-operator',
          defined: true,
        })
      }
    }

    return next()
  })
