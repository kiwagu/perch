/**
 * A session that ended while its device stayed connected: it expired with its socket open (the
 * session is read only at a hello), then a revoke from the device list marked it ended at its
 * expiry and closed nothing, since it was no longer live. Its socket is still registered.
 */

import { expect } from 'vitest'

import type { LocalDb } from '@workspace/data'
import type { IdentityId } from '@workspace/ids'

import { liveSession } from '../auth-handler/__fixtures__/mount'
import type { AuthSessions } from '../auth-sessions'

import moveEndStatement from './device-session-move-end.surql'

/**
 * Expires the session `token` holds now, on `clock`, then revokes it as the device list does: the
 * revoke answers `already-ended`, so its caller closes no socket.
 */
export async function expiredThenRevoked(
  local: LocalDb,
  sessions: Pick<AuthSessions, 'read' | 'revoke'>,
  clock: { now(): number },
  identity: IdentityId,
  token: string,
): Promise<void> {
  const session = await liveSession(sessions, token)

  await local.db.query(moveEndStatement, { session_token: token, ends_at: new Date(clock.now()) })

  expect((await sessions.revoke(identity, session))._unsafeUnwrap().kind).toBe('already-ended')
}
