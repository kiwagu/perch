import { ORPCError } from '@orpc/server'
import type { StandardHandlerOptions } from '@orpc/server/standard'

import type { Logger } from '@workspace/logger'

import type { RpcInitialContext } from './context'

/** An interceptor of the handler, around the decode of a call and its procedure. */
type HandlerInterceptor = NonNullable<
  StandardHandlerOptions<RpcInitialContext>['interceptors']
>[number]

/** A refusal every procedure declares, its message its code. */
const declared = (code: 'bad-request' | 'internal', status: number) =>
  new ORPCError(code, { status, message: code, defined: true })

/**
 * The entry's one boundary for what no procedure declares: a declared error passes untouched; a
 * body that does not decode, or an input its schema refuses, is `bad-request` with no issue list
 * and no cause; anything else (an output its schema refuses, a throw) is `internal`, logged once
 * by the procedure's path with a fixed message, never the thrown value's text.
 */
export function errorBoundary(log: Pick<Logger, 'error'>): HandlerInterceptor {
  return async (options) => {
    try {
      return await options.next()
    } catch (error) {
      if (error instanceof ORPCError && error.defined) {
        throw error
      }

      if (error instanceof ORPCError && error.code === 'BAD_REQUEST') {
        throw declared('bad-request', 400)
      }

      const path = options.request.url.pathname.slice((options.prefix ?? '').length + 1)

      log.error({ path }, 'a procedure failed')

      throw declared('internal', 500)
    }
  }
}
