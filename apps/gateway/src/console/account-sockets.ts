import { CLOSE } from '@workspace/replica/protocol'

import type { ConnectionRegistry } from '../sync/connections'

import type { AccountSockets } from './application/console.port'

/**
 * The sockets of accounts as the console's actions close them, over the gateway's registry of
 * sync connections: a ban closes every socket of the account with 4004 (`CLOSE.banned`), any
 * other ending with 4001 (`CLOSE.revoked`); an action that ends the account's sessions takes the
 * registry's mark right before its ending and, once it committed, closes every socket the
 * account held then and every socket of a session it ended (`ConnectionRegistry.closeEnded`).
 */
export function accountSockets(
  registry: Pick<ConnectionRegistry, 'close' | 'mark' | 'closeEnded'>,
): AccountSockets {
  return {
    mark: () => registry.mark(),
    closeBanned: (identity) => registry.close(identity, undefined, CLOSE.banned),
    closeRevoked: (identity) => registry.close(identity, undefined, CLOSE.revoked),
    closeEnded: (identity, mark, sessions) =>
      registry.closeEnded(identity, mark, sessions, CLOSE.revoked),
  }
}
