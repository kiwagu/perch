import { ORPCError, os } from '@orpc/server'

import type { DataError } from '@workspace/data'

import type { AuthSessions } from '../auth/auth-sessions'
import { bearerCaller } from '../auth/bearer-caller'

import type { RpcInitialContext } from './context'

/** What the session middleware reads the caller with, and whom it tells a failed read. */
export interface SessionDeps {
  readonly sessions: Pick<AuthSessions, 'read'>
  readonly onFailure: (error: DataError) => void
}

/** A refusal every procedure declares, its message its code. */
const declared = (code: 'bad-request' | 'unauthorized' | 'internal', status: number) =>
  new ORPCError(code, { status, message: code, defined: true })

/**
 * Admits a call's caller (`bearerCaller`, one session read, the roles read with it): a missing or
 * malformed `X-Perch-Device` is `bad-request` before any token is read, no live session of that
 * device `unauthorized`, a read that failed `internal` once `onFailure` heard it; an admitted
 * caller joins the context.
 */
export function sessionMiddleware(deps: SessionDeps) {
  return os.$context<RpcInitialContext>().middleware(async ({ context, next }) => {
    const caller = await bearerCaller(deps.sessions, context.request)

    switch (caller.kind) {
      case 'bad-request':
        throw declared('bad-request', 400)
      case 'unauthorized':
        throw declared('unauthorized', 401)
      case 'failed':
        deps.onFailure(caller.error)
        throw declared('internal', 500)
      case 'caller':
        return next({ context: { caller } })
    }
  })
}
