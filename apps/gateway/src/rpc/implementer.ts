import { implement } from '@orpc/server'

import { contract } from '@workspace/rpc'

import type { RpcInitialContext } from './context'
import { roleGate } from './role-gate'
import { type SessionDeps, sessionMiddleware } from './session'

/**
 * The contract's implementer for the gateway: every procedure built from it admits its caller
 * (`sessionMiddleware`), then judges the roles its meta names (`roleGate`), then its input.
 */
export function rpcImplementer(deps: SessionDeps) {
  return implement(contract)
    .$context<RpcInitialContext>()
    .use(sessionMiddleware(deps))
    .use(roleGate)
}

export type RpcImplementer = ReturnType<typeof rpcImplementer>

/** The procedures the entry serves, as the contract shapes them. */
export type RpcProcedures = Parameters<RpcImplementer['router']>[0]

/** The router of `procedures`, as the entry serves it. */
export function rpcRouter(os: RpcImplementer, procedures: RpcProcedures) {
  return os.router(procedures)
}

/** The router the entry serves. */
export type RpcRouter = ReturnType<typeof rpcRouter>
