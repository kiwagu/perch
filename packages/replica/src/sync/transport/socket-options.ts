/**
 * What the device's WebSocket transport is given: where it connects and with which token, the
 * device it names, whom it tells of memberships, roles and an ending, its clock, and the parts of
 * the platform it uses (the socket, the device's network, the draw of each delay).
 */

import type { PlatformRole } from '@workspace/kernel'

import type { Clock } from '../../clock'
import type { MembershipList } from '../../protocol'

import type { DeviceCredentials, EndReason } from './port'

/** The part of a WebSocket the transport uses. */
export type SocketLike = Pick<WebSocket, 'addEventListener' | 'send' | 'close'>

/**
 * The device's network as the platform tells it: whether it says the device has one now, and
 * its changes (a browser's `online` and `offline` events); `onOnlineChange` returns what stops
 * hearing them.
 */
export interface DeviceNetwork {
  readonly online: () => boolean
  readonly onOnlineChange: (listener: () => void) => () => void
}

export interface WebSocketTransportOptions {
  readonly url: string
  readonly credentials: () => DeviceCredentials | undefined
  /** The device's own id, named in every hello. */
  readonly device: string
  /** Hears the identity's memberships: those it was welcomed with, then each change of them. */
  readonly onMemberships?: (list: MembershipList) => void
  /** Hears the account's platform roles each welcome carries, after its memberships. */
  readonly onRoles?: (roles: readonly PlatformRole[]) => void
  /**
   * The gateway refused the token or the protocol, or signed the device out, at its own request,
   * from another device or for its account's sake: no reconnect follows.
   */
  readonly onEnded: (reason: EndReason) => void
  readonly clock: Clock
  /** Opens a socket; `new WebSocket(url)` by default. */
  readonly socket?: (url: string) => SocketLike
  /**
   * The device's network, heard while the transport is started: once it is back, a reconnect
   * waiting for its delay connects after a draw from 0 up to a second instead, unless it is due
   * sooner, and the delays start over. Without it, only the delays bring the channel back.
   */
  readonly network?: DeviceNetwork
  /** Draws each delay: a number in [0, 1), as `Math.random` gives; `Math.random` by default. */
  readonly random?: () => number
}
