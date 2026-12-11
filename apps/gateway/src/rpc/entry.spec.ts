import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import { openStand, type Stand } from '../__fixtures__/stand'
import { closeConsoleAuth } from '../console/__fixtures__/operators'

import { rpcRequest } from './__fixtures__/rpc-request'
import { ADDRESS, servedEntry } from './__fixtures__/served-entry'

afterEach(closeConsoleAuth)

describe('rpcEntry', () => {
  it('answers no path outside /rpc/, so the server tries its other routes', async () => {
    const { entry, ann, reads } = await servedEntry()

    for (const path of ['/console/accounts', '/rpc', '/rpcx/accounts/list', '/auth/rpc/x']) {
      expect(await entry(rpcRequest(path, { as: ann, body: {} }), ADDRESS)).toBeUndefined()
    }

    expect(reads).toEqual([])
  })

  it('answers no procedure it does not serve', async () => {
    const { entry, ann } = await servedEntry()

    for (const path of ['/rpc/accounts/nope', '/rpc/accounts', '/rpc/', '/rpc/users/list']) {
      expect(await entry(rpcRequest(path, { as: ann, body: {} }), ADDRESS)).toBeUndefined()
    }
  })

  it('takes POST only: GET, PUT and DELETE answer 405 with Allow: POST before the caller is read', async () => {
    const { call, reads } = await servedEntry()

    for (const method of ['GET', 'PUT', 'DELETE']) {
      expect(await call('/rpc/accounts/list', { method })).toMatchObject({
        status: 405,
        code: 'method-not-allowed',
        allow: 'POST',
      })
    }

    expect(reads).toEqual([])
  })

  it('adds WWW-Authenticate: Bearer to a 401', async () => {
    const { call } = await servedEntry()

    expect(
      await call('/rpc/accounts/list', { token: null, body: { page: 1, size: 25 } }),
    ).toMatchObject({
      status: 401,
      code: 'unauthorized',
      defined: true,
      wwwAuthenticate: 'Bearer',
    })
  })

  it('serves accounts.change-email at /rpc/accounts/change-email', async () => {
    const { call, bob } = await servedEntry()

    expect(
      await call('/rpc/accounts/change-email', {
        body: { id: bob.identity, email: 'robert@example.test' },
      }),
    ).toMatchObject({ status: 200, text: '{}' })
  })
})

describe('rpcEntry, as the server serves it', () => {
  let stand: Stand

  beforeAll(async () => {
    stand = await openStand()
  })

  afterAll(async () => {
    await stand.close()
  })

  it('answers 413 to a body past 16 KiB', async () => {
    const operator = await stand.operator()

    expect(
      await stand.ask({
        method: 'POST',
        path: '/rpc/accounts/list',
        as: operator,
        body: { json: { q: 'x'.repeat(17 * 1024), page: 1, size: 25 } },
      }),
    ).toMatchObject({ status: 413, body: undefined })
  })
})
