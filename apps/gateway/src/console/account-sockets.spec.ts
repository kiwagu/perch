import { describe, expect, it } from 'vitest'

import { type DeviceSessionId, device_sessionIdFactory, identityIdFactory } from '@workspace/ids'
import { CLOSE } from '@workspace/replica/protocol'

import type { ConnectionRegistry } from '../sync/connections'

import { accountSockets } from './account-sockets'

/** A registry that keeps each call it is asked for. */
function recordingRegistry() {
  const calls: unknown[][] = []
  const registry: Pick<ConnectionRegistry, 'close' | 'mark' | 'closeEnded'> = {
    mark: () => {
      calls.push(['mark'])

      return 7
    },
    close: async (identity, device, code) => {
      calls.push(['close', identity, device, code])
    },
    closeEnded: async (identity, mark, sessions, code) => {
      calls.push(['closeEnded', identity, mark, sessions, code])
    },
  }

  return { registry, calls }
}

describe('accountSockets', () => {
  it('closes every socket of a banned account with the ban code', async () => {
    const { registry, calls } = recordingRegistry()
    const identity = identityIdFactory.create()

    await accountSockets(registry).closeBanned(identity)

    expect(calls).toEqual([['close', identity, undefined, CLOSE.banned]])
    expect(CLOSE.banned).toBe(4004)
  })

  it('closes every socket of a signed-out account with the revoked code', async () => {
    const { registry, calls } = recordingRegistry()
    const identity = identityIdFactory.create()

    await accountSockets(registry).closeRevoked(identity)

    expect(calls).toEqual([['close', identity, undefined, CLOSE.revoked]])
    expect(CLOSE.revoked).toBe(4001)
  })

  it('takes the mark and closes what an ending must close with the revoked code', async () => {
    const { registry, calls } = recordingRegistry()
    const identity = identityIdFactory.create()
    const sessions: DeviceSessionId[] = [device_sessionIdFactory.create()]
    const sockets = accountSockets(registry)

    expect(sockets.mark()).toBe(7)
    await sockets.closeEnded(identity, 7, sessions)

    expect(calls).toEqual([['mark'], ['closeEnded', identity, 7, sessions, CLOSE.revoked]])
  })
})
