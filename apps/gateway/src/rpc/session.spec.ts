import { afterEach, describe, expect, it } from 'vitest'

import { dataError } from '@workspace/data'
import { CONTRACT_ROLES } from '@workspace/kernel'

import { closeConsoleAuth, setRole, waitingSignIn } from '../console/__fixtures__/operators'

import { servedEntry } from './__fixtures__/served-entry'

afterEach(closeConsoleAuth)

/** The input of a list's first page. */
const FIRST_PAGE = { page: 1, size: 25 }

describe('sessionMiddleware', () => {
  it('answers 400 bad-request without a valid X-Perch-Device, before any session is read', async () => {
    const { call, reads } = await servedEntry()

    // No header, an empty one, and one past the protocol's 64 characters.
    for (const device of [null, '', 'd'.repeat(65)]) {
      expect(await call('/rpc/accounts/list', { device, body: FIRST_PAGE })).toMatchObject({
        status: 400,
        code: 'bad-request',
        defined: true,
      })
    }

    expect(reads).toEqual([])
  })

  it('answers 401 unauthorized without a token, and with a token no session holds', async () => {
    const { call } = await servedEntry()

    for (const token of [null, 'nonsense']) {
      expect(await call('/rpc/accounts/list', { token, body: FIRST_PAGE })).toMatchObject({
        status: 401,
        code: 'unauthorized',
        defined: true,
      })
    }
  })

  it("answers 401 to an operator's token from another device than its session's", async () => {
    const { call } = await servedEntry()

    expect(await call('/rpc/accounts/list', { device: 'phone', body: FIRST_PAGE })).toMatchObject({
      status: 401,
      code: 'unauthorized',
    })
  })

  it("answers 401 to an operator's sign-in still waiting for its admission", async () => {
    const { auth, call, ann } = await servedEntry()
    const waiting = await waitingSignIn(auth, ann, 'phone')

    expect(
      await call('/rpc/accounts/list', { token: waiting, device: 'phone', body: FIRST_PAGE }),
    ).toMatchObject({ status: 401, code: 'unauthorized' })
  })

  it('answers 403 not-operator to an account that is no operator', async () => {
    const { call, bob } = await servedEntry()

    expect(await call('/rpc/accounts/list', { as: bob, body: FIRST_PAGE })).toMatchObject({
      status: 403,
      code: 'not-operator',
      defined: true,
    })
    expect(await call('/rpc/accounts/read', { as: bob, body: { id: bob.identity } })).toMatchObject(
      { status: 403, code: 'not-operator' },
    )
  })

  it('reads the session once per call', async () => {
    const { call, reads, ann } = await servedEntry()

    expect(await call('/rpc/accounts/list', { body: FIRST_PAGE })).toMatchObject({ status: 200 })
    expect(reads).toEqual([ann.token])
  })

  it('refuses an operator whose role was taken back at its next call', async () => {
    const { auth, call, ann } = await servedEntry()

    expect(await call('/rpc/accounts/list', { body: FIRST_PAGE })).toMatchObject({ status: 200 })

    await setRole(auth, ann.identity, 'user')

    expect(await call('/rpc/accounts/list', { body: FIRST_PAGE })).toMatchObject({
      status: 403,
      code: 'not-operator',
    })

    // A grant admits the next call.
    await setRole(auth, ann.identity, CONTRACT_ROLES.operator)

    expect(await call('/rpc/accounts/list', { body: FIRST_PAGE })).toMatchObject({ status: 200 })
  })

  it('answers 500 internal to a session that could not be read, which onFailure hears once, with no cause in the answer', async () => {
    const error = dataError(
      'data:QUERY_FAILED',
      'the sessions are gone',
      new Error('a secret text'),
    )
    const { call, failures } = await servedEntry({
      sessions: () => ({ read: async () => ({ kind: 'failed', error }) as const }),
    })
    const answer = await call('/rpc/accounts/list', { body: FIRST_PAGE })

    expect(answer).toMatchObject({ status: 500, code: 'internal', defined: true })
    expect(answer.text).not.toContain('a secret text')
    expect(answer.text).not.toContain('the sessions are gone')
    expect(failures).toEqual([error])
  })

  it('judges the caller before the input', async () => {
    const { call } = await servedEntry()

    expect(
      await call('/rpc/accounts/list', { token: null, body: { page: 0, size: 7, extra: true } }),
    ).toMatchObject({ status: 401, code: 'unauthorized' })
  })
})
