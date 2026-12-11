import { afterEach, describe, expect, it } from 'vitest'

import { identityIdFactory } from '@workspace/ids'
import { CONTRACT_ROLES } from '@workspace/kernel'

import { ACCOUNTS } from '../platform/accounts.port'

import { fakeFetch } from './__fixtures__/gateway-fetch'
import { bootRoot } from './__fixtures__/root'
import { rpcOk, rpcRefused } from './__fixtures__/rpc-answers'
import { signedIn } from './__fixtures__/signed-in'
import { accountsApi } from './accounts-api'
import type { AppServices } from './root'
import { type KeptDevice, memoryStorage, savedRoles, saveRoles } from './storage'

let services: AppServices | undefined
const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  await services?.close()
  services = undefined

  for (const cleanup of cleanups.splice(0)) {
    await cleanup()
  }
})

const ann: KeptDevice = {
  identity: { id: identityIdFactory.create(), email: 'ann@example.test' },
  token: 'token-ann',
  memberships: [],
  revision: 0,
}

describe('createAppRoot binds ACCOUNTS', () => {
  it('builds the accounts adapter only when ACCOUNTS is first resolved', async () => {
    const storage = memoryStorage()
    let built = 0

    signedIn(storage, ann)

    const { result } = await bootRoot(cleanups, storage, [], [], {
      accountsApi: (deps) => {
        built += 1

        return accountsApi('https://perch.test/backend', {
          ...deps,
          fetcher: fakeFetch(rpcOk({ accounts: [], total: 0 })).fetcher,
        })
      },
    })

    services = result._unsafeUnwrap()

    expect(built).toBe(0)

    const first = services.container.get(ACCOUNTS)

    expect(services.container.get(ACCOUNTS)).toBe(first)
    expect(built).toBe(1)
  })

  it("over the console's procedures, asking with the token saved for the account this tab shows and the device's id", async () => {
    const storage = memoryStorage()
    const gateway = fakeFetch(rpcOk({ accounts: [], total: 0 }))

    signedIn(storage, ann)

    const { result } = await bootRoot(cleanups, storage, [], [], {
      accountsApi: (deps) =>
        accountsApi('https://perch.test/backend', { ...deps, fetcher: gateway.fetcher }),
    })

    services = result._unsafeUnwrap()

    const accounts = services.container.get(ACCOUNTS)

    expect((await accounts.list({ q: '', page: 1, size: 25 }))._unsafeUnwrap()).toEqual({
      accounts: [],
      total: 0,
    })
    expect(gateway.sent.map(({ authorization, device }) => [authorization, device])).toEqual([
      ['Bearer token-ann', storage.get('perch.device.id')],
    ])
  })

  it('takes operator off the roles of the account that asked once the gateway refuses it as no operator, and the session tells it', async () => {
    const storage = memoryStorage()
    const gateway = fakeFetch(rpcRefused('not-operator', 403))

    const session = signedIn(storage, ann)

    saveRoles(storage, session, [CONTRACT_ROLES.operator])

    const { result } = await bootRoot(cleanups, storage, [], [], {
      accountsApi: (deps) =>
        accountsApi('https://perch.test/backend', { ...deps, fetcher: gateway.fetcher }),
    })

    services = result._unsafeUnwrap()

    const heard: string[][] = []

    services.session.onRoles((roles) => heard.push([...roles]))

    expect([...services.session.roles()]).toEqual([CONTRACT_ROLES.operator])

    const refused = await services.container.get(ACCOUNTS).list({ q: '', page: 1, size: 25 })

    expect(refused._unsafeUnwrapErr().code).toBe('not-operator')
    expect(savedRoles(storage, session)).toEqual([])
    expect(services.session.roles().size).toBe(0)
    expect(heard).toEqual([[]])
  })
})
