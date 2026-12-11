import { RPCHandler } from '@orpc/server/fetch'

import type { DataError } from '@workspace/data'
import { createLogger, type Logger } from '@workspace/logger'

import type { AuthSessions } from '../auth/auth-sessions'

import { errorBoundary } from './boundary'
import {
  type RpcImplementer,
  type RpcProcedures,
  type RpcRouter,
  rpcImplementer,
  rpcRouter,
} from './implementer'

/** The path the entry answers under. */
export const RPC_PREFIX = '/rpc'

/**
 * The entry as the server's route: its answer to a call from the client address `from`, or
 * `undefined` for a path it does not serve; and the router it serves.
 */
export type RpcEntry = ((request: Request, from: string) => Promise<Response | undefined>) & {
  readonly router: RpcRouter
}

export interface RpcEntryOptions {
  /** The sessions a caller is admitted by. */
  readonly sessions: Pick<AuthSessions, 'read'>
  /** Hears each failure of the gateway a call answered `internal` for. */
  readonly onFailure: (error: DataError) => void
  /** The procedures, built over the implementer the entry gives them. */
  readonly procedures: (os: RpcImplementer) => RpcProcedures
  /** Where a failure no procedure declares is logged. */
  readonly log?: Pick<Logger, 'error'>
}

/**
 * The request-reply entry: under `/rpc/`, one POST per call to `/rpc/<procedure path>` with the
 * body `{ json: <input> }`. A method other than POST is answered 405 with `Allow: POST` before
 * anything is read; a path it serves no procedure at answers nothing, so the server tries its
 * other routes. A 401 tells the caller to bring a Bearer token, as every route of the gateway does.
 */
export function rpcEntry(options: RpcEntryOptions): RpcEntry {
  const os = rpcImplementer({ sessions: options.sessions, onFailure: options.onFailure })
  const router = rpcRouter(os, options.procedures(os))
  const handler = new RPCHandler(router, {
    interceptors: [errorBoundary(options.log ?? createLogger('rpc'))],
  })

  const entry = async (request: Request, from: string): Promise<Response | undefined> => {
    if (!new URL(request.url).pathname.startsWith(`${RPC_PREFIX}/`)) {
      return undefined
    }

    if (request.method !== 'POST') {
      return Response.json(
        { code: 'method-not-allowed' },
        { status: 405, headers: { Allow: 'POST' } },
      )
    }

    const { matched, response } = await handler.handle(request, {
      prefix: RPC_PREFIX,
      context: { request, from },
    })

    if (!matched) {
      return undefined
    }

    if (response.status === 401) {
      response.headers.set('WWW-Authenticate', 'Bearer')
    }

    return response
  }

  return Object.assign(entry, { router })
}
