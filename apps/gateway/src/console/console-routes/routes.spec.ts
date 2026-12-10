import { errAsync } from 'neverthrow'
import { afterEach, describe, expect, it } from 'vitest'

import { type DataError, dataError } from '@workspace/data'
import { CONTRACT_ROLES, CONTRACT_VALUES } from '@workspace/kernel'

import { KeyedTurns } from '../../keyed-turns'
import {
  type Ask,
  type ConsoleAuth,
  closeConsoleAuth,
  consoleRequest,
  openConsoleAuth,
  setRole,
  signedUp,
} from '../__fixtures__/operators'
import { unaskedActions } from '../__fixtures__/unasked-actions'
import { AccountBans } from '../account-bans'
import { AccountDirectory } from '../account-directory'

import { consoleRoutes } from './routes'

afterEach(closeConsoleAuth)

/** The client address every request comes from. */
const ADDRESS = '203.0.113.1'

/** The longest an id is, as the contract says it. */
const { maxLength: MAX_ID } = CONTRACT_VALUES.id

/** A route's answer: its status, its JSON body (none when empty) and its headers. */
async function answered(response: Response | undefined) {
  if (response === undefined) {
    return expect.unreachable('the routes answered nothing')
  }

  const text = await response.text()

  return {
    status: response.status,
    body: text === '' ? undefined : (JSON.parse(text) as unknown),
    headers: response.headers,
  }
}

/**
 * The console's routes over an in-memory directory, with an operator (ann) and an account that is
 * none (bob) signed up; the accounts are read through `accounts`, which records each read.
 */
async function served(
  options: {
    readonly accounts?: (real: AccountDirectory) => Pick<AccountDirectory, 'list' | 'read'>
    readonly sessions?: (auth: ConsoleAuth) => Pick<ConsoleAuth['sessions'], 'read'>
  } = {},
) {
  const auth = await openConsoleAuth()
  const failures: DataError[] = []
  const reads: string[] = []
  const real = new AccountDirectory(auth.local)
  const directory = options.accounts?.(real) ?? real
  const sessions = options.sessions?.(auth) ?? auth.sessions
  const routes = consoleRoutes({
    sessions: {
      read: (token) => sessions.read(token),
      revokeAll: (identity) => auth.sessions.revokeAll(identity),
      identityOf: (email) => auth.sessions.identityOf(email),
    },
    accounts: {
      list: (search) => {
        reads.push('list')

        return directory.list(search)
      },
      read: (identity) => {
        reads.push('read')

        return directory.read(identity)
      },
    },
    bans: new AccountBans({ directory: auth.local, clock: auth.clock }),
    ...unaskedActions,
    // No read closes a socket.
    connections: { close: async () => {}, mark: () => 0, closeEnded: async () => {} },
    turns: new KeyedTurns<string>(),
    onFailure: (error) => failures.push(error),
  })
  const ann = await signedUp(auth, 'ann@example.test', {
    role: CONTRACT_ROLES.operator,
    name: 'Ann',
  })
  const bob = await signedUp(auth, 'bob@example.test', { name: 'Bob' })
  const ask = async (method: string, path: string, by: Ask = { as: ann }) =>
    answered(await routes(consoleRequest(method, path, by), ADDRESS))

  return { auth, routes, ann, bob, ask, failures, reads }
}

describe('consoleRoutes: an id past the bound', () => {
  it('answers 400 bad-request to an id longer than the contract allows at every path of an account, before looking for an account', async () => {
    const { ask, reads } = await served()
    const [shorter, longer] = ['a'.repeat(MAX_ID), 'a'.repeat(MAX_ID + 1)]

    for (const [method, suffix] of [
      ['GET', ''],
      ['POST', '/rename'],
      ['POST', '/email'],
      ['POST', '/ban'],
      ['POST', '/unban'],
      ['POST', '/sign-out'],
      ['POST', '/reset'],
      ['POST', '/verification'],
      ['POST', '/removal'],
    ] as const) {
      expect(await ask(method, `/console/accounts/${shorter}${suffix}`)).toMatchObject({
        status: 404,
        body: { code: 'account-gone' },
      })
      expect(await ask(method, `/console/accounts/${longer}${suffix}`)).toMatchObject({
        status: 400,
        body: { code: 'bad-request' },
      })
    }

    expect(reads).toEqual([])
  })

  it('judges who sends the request before the id: a caller that is no operator answers 403', async () => {
    const { ask, bob } = await served()

    expect(
      await ask('GET', `/console/accounts/${'a'.repeat(MAX_ID + 1)}`, { as: bob }),
    ).toMatchObject({
      status: 403,
      body: { code: 'not-operator' },
    })
  })
})

describe('consoleRoutes: the operator gate', () => {
  it('refuses an account that is no operator 403 not-operator at every path, and reads no account for it', async () => {
    const { ask, ann, bob, reads } = await served()

    for (const path of [
      '/console/accounts',
      '/console/accounts?page=0',
      `/console/accounts/${ann.identity}`,
      '/console/accounts/nonsense',
    ]) {
      expect(await ask('GET', path, { as: bob })).toMatchObject({
        status: 403,
        body: { code: 'not-operator' },
      })
    }

    expect(await ask('POST', '/console/accounts', { as: bob })).toMatchObject({ status: 403 })
    expect(reads).toEqual([])
  })

  it('answers 401 without a live session and 400 without a valid device, reading no account', async () => {
    const { ask, ann, reads } = await served()
    const unsigned = await ask('GET', '/console/accounts', { device: ann.device })

    expect(unsigned).toMatchObject({ status: 401, body: { code: 'unauthorized' } })
    expect(unsigned.headers.get('WWW-Authenticate')).toBe('Bearer')
    expect(
      await ask('GET', `/console/accounts/${ann.identity}`, { as: ann, token: 'nonsense' }),
    ).toMatchObject({ status: 401 })
    expect(await ask('GET', '/console/accounts', { as: ann, device: null })).toMatchObject({
      status: 400,
      body: { code: 'bad-request' },
    })
    expect(reads).toEqual([])
  })

  it('refuses an operator whose role was taken back at its next request', async () => {
    const { auth, ask, ann } = await served()

    expect(await ask('GET', '/console/accounts')).toMatchObject({ status: 200 })

    await setRole(auth, ann.identity, 'user')

    expect(await ask('GET', '/console/accounts')).toMatchObject({
      status: 403,
      body: { code: 'not-operator' },
    })
  })
})

describe('consoleRoutes: paths and methods', () => {
  it('answers 405 with the method a path takes in Allow', async () => {
    const { ask, ann } = await served()

    for (const [method, path] of [
      ['POST', '/console/accounts'],
      ['DELETE', `/console/accounts/${ann.identity}`],
    ] as const) {
      const { status, body, headers } = await ask(method, path)

      expect({ status, body, allow: headers.get('Allow') }).toEqual({
        status: 405,
        body: { code: 'method-not-allowed' },
        allow: 'GET',
      })
    }
  })

  it('answers no other path, so the server tries its other routes', async () => {
    const { routes, ann } = await served()

    for (const path of [
      '/console',
      '/console/accounts/',
      `/console/accounts/${ann.identity}/nonsense`,
      `/console/accounts/${ann.identity}/ban/again`,
      '/console/accounts//ban',
      '/console/accountsx',
      '/console/users',
    ]) {
      expect(await routes(consoleRequest('GET', path, { as: ann }), ADDRESS)).toBeUndefined()
    }
  })
})

describe('consoleRoutes: failures', () => {
  it('answers 500 internal to a failure of the directory, which onFailure hears', async () => {
    const error = dataError('data:QUERY_FAILED', 'the directory is gone')
    const { ask, ann, failures } = await served({
      accounts: () => ({ list: () => errAsync(error), read: () => errAsync(error) }),
    })

    expect(await ask('GET', '/console/accounts')).toMatchObject({
      status: 500,
      body: { code: 'internal' },
    })
    expect(await ask('GET', `/console/accounts/${ann.identity}`)).toMatchObject({
      status: 500,
      body: { code: 'internal' },
    })
    expect(failures.splice(0)).toEqual([error, error])
  })

  it('answers 500 internal to a session that could not be read, which onFailure hears', async () => {
    const error = dataError('data:QUERY_FAILED', 'the sessions are gone')
    const { ask, failures, reads } = await served({
      sessions: () => ({ read: async () => ({ kind: 'failed', error }) as const }),
    })

    expect(await ask('GET', '/console/accounts')).toMatchObject({
      status: 500,
      body: { code: 'internal' },
    })
    expect(failures.splice(0)).toEqual([error])
    expect(reads).toEqual([])
  })
})
