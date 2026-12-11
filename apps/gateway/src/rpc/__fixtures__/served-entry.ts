/**
 * The request-reply entry over real gateway sessions on an in-memory directory, for its specs: an
 * operator (ann) and an account that is none (bob) signed up; every session read counted in
 * `reads`, every failure `onFailure` heard in `failures`, every line the entry logged in `logged`.
 * The procedures answer fixed outputs (`stubProcedures`) unless a spec names its own.
 */

import type { DataError } from '@workspace/data'
import { CONTRACT_ROLES } from '@workspace/kernel'
import type { Logger } from '@workspace/logger'

import type { AuthSessions } from '../../auth/auth-sessions'
import { type ConsoleAuth, openConsoleAuth, signedUp } from '../../console/__fixtures__/operators'
import { rpcEntry } from '../entry'
import type { RpcImplementer, RpcProcedures } from '../implementer'

import { envelope, type RpcAsk, rpcRequest } from './rpc-request'
import { stubProcedures } from './stub-procedures'

/** The client address every call comes from. */
export const ADDRESS = '203.0.113.1'

/** A line the entry logged: its fields and its message. */
export interface Logged {
  readonly fields: unknown
  readonly message: unknown
}

export interface ServedEntryOptions {
  /** The procedures the entry serves, the stubs unless named. */
  readonly procedures?: (os: RpcImplementer) => RpcProcedures
  /** Stands between the entry and the sessions, given the real ones. */
  readonly sessions?: (auth: ConsoleAuth) => Pick<AuthSessions, 'read'>
}

export async function servedEntry(options: ServedEntryOptions = {}) {
  const auth = await openConsoleAuth()
  const reads: string[] = []
  const failures: DataError[] = []
  const logged: Logged[] = []
  const sessions = options.sessions?.(auth) ?? auth.sessions
  const log: Pick<Logger, 'error'> = {
    error: (fields: unknown, message?: unknown) => {
      logged.push({ fields, message })
    },
  }
  const entry = rpcEntry({
    sessions: {
      read: (token) => {
        reads.push(token)

        return sessions.read(token)
      },
    },
    onFailure: (error) => failures.push(error),
    log,
    procedures: options.procedures ?? ((os) => stubProcedures(os)),
  })
  const ann = await signedUp(auth, 'ann@example.test', { role: CONTRACT_ROLES.operator })
  const bob = await signedUp(auth, 'bob@example.test')

  /** A call to `path` as `ask` says it, sent by ann unless it names another sender. */
  const call = async (path: string, ask: RpcAsk = {}) =>
    envelope(await entry(rpcRequest(path, { as: ann, ...ask }), ADDRESS))

  reads.splice(0)

  return { auth, entry, reads, failures, logged, ann, bob, call }
}
