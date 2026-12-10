/**
 * A sign-in that lands in the window an ending of every session of an account leaves between its
 * commit and the close of the account's sockets: a sign-out everywhere, the console's or the
 * account's own, and the console's reset of a second factor each end the sessions in one step and
 * close the sockets in the next. The sign-in's device then says hello, and its hello meets the
 * close one of two ways: it registered before the close, or it read the registry's epoch before the
 * close and registers after it.
 */

import { ResultAsync } from 'neverthrow'
import { expect } from 'vitest'

import type { DeviceSessionId, IdentityId } from '@workspace/ids'

import type { ConnectionRegistry } from '../../sync/connections'
import { type fakeConnection, liveSession, welcomed } from '../auth-handler/__fixtures__/mount'
import type { AuthSessions } from '../auth-sessions'

/** How the hello of a sign-in in the window meets the close. */
export const HELLO_TIMINGS = ['registered before the close', 'registers after the close'] as const

export type HelloTiming = (typeof HELLO_TIMINGS)[number]

export interface SignInWindowOptions {
  readonly registry: ConnectionRegistry
  readonly sessions: Pick<AuthSessions, 'read'>
  /** The account the ending ends and the sign-in signs in to. */
  readonly identity: IdentityId
  /** The device that signs in. */
  readonly device: string
  readonly timing: HelloTiming
  /** Signs the account in on the device: the raw token of the session it was answered. */
  readonly signIn: () => Promise<string>
}

/**
 * A sign-in of `device` in the window, run by `during` once the ending answered and before its
 * close (`afterEnding` puts it there), then its device's hello as `timing` says: registered right
 * away, or its epoch and session read right away and its registration made by `socket`, once the
 * action answered.
 */
export function signInWindow(options: SignInWindowOptions) {
  const { registry, identity, device } = options
  let token: string | undefined
  let socket: ReturnType<typeof fakeConnection> | undefined
  let read: { readonly epoch: number; readonly session: DeviceSessionId } | undefined

  return {
    during: async (): Promise<void> => {
      token = await options.signIn()

      // As a hello reads: the epoch first, then the session.
      const epoch = registry.epoch()
      const session = await liveSession(options.sessions, token)

      if (options.timing === 'registered before the close') {
        socket = welcomed(registry, identity, device, session, epoch)
      } else {
        read = { epoch, session }
      }
    },
    /** The sign-in's socket once the action answered, registered by then; none when refused. */
    socket: (): ReturnType<typeof fakeConnection> | undefined => {
      if (read !== undefined) {
        socket = welcomed(registry, identity, device, read.session, read.epoch)
        read = undefined
      }

      return socket
    },
    /** The sign-in's session token; the test fails when the window never opened. */
    token: (): string => token ?? expect.unreachable('the sign-in ran in the window'),
  }
}

/**
 * `ending` answering only once `during` ran after it, so what `during` does lands between the
 * ending's commit and what its caller does next; an ending that failed runs nothing.
 */
export function afterEnding<A extends unknown[], T, E>(
  ending: (...args: A) => ResultAsync<T, E>,
  during: () => Promise<void>,
): (...args: A) => ResultAsync<T, E> {
  return (...args) =>
    ending(...args).andThen((value) => ResultAsync.fromSafePromise(during()).map(() => value))
}
