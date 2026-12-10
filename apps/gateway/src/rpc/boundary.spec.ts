import { afterEach, describe, expect, it } from 'vitest'

import { closeConsoleAuth } from '../console/__fixtures__/operators'

import { servedEntry } from './__fixtures__/served-entry'
import { stubProcedures } from './__fixtures__/stub-procedures'

afterEach(closeConsoleAuth)

/** The input of a list's first page. */
const FIRST_PAGE = { page: 1, size: 25 }

describe('errorBoundary', () => {
  it('answers a body that is not JSON 400 bad-request, declared, before the caller is read', async () => {
    const { call, reads, logged } = await servedEntry()

    expect(await call('/rpc/accounts/list', { body: 'not json' })).toMatchObject({
      status: 400,
      code: 'bad-request',
      defined: true,
    })
    expect(reads).toEqual([])
    expect(logged).toEqual([])
  })

  it('answers an input past its schema 400 bad-request, with no data', async () => {
    const { call, logged } = await servedEntry()
    const answer = await call('/rpc/accounts/list', { body: { page: 0, size: 25 } })

    expect(answer).toMatchObject({ status: 400, code: 'bad-request', defined: true })
    expect(answer.data).toBeUndefined()
    expect(answer.text).not.toContain('issues')
    expect(logged).toEqual([])
  })

  it('answers an input with a key its procedure does not take 400 bad-request', async () => {
    const { call, bob } = await servedEntry()

    expect(
      await call('/rpc/accounts/unban', { body: { id: bob.identity, reason: 'spam' } }),
    ).toMatchObject({ status: 400, code: 'bad-request', defined: true })
  })

  it('answers an output that fails its schema 500 internal, declared, logged once by its path, onFailure not called', async () => {
    const { call, logged, failures } = await servedEntry({
      procedures: (os) =>
        stubProcedures(os, {
          // An output the contract refuses: a total below zero.
          list: os.accounts.list.handler(() => ({ accounts: [], total: -1 })),
        }),
    })

    expect(await call('/rpc/accounts/list', { body: FIRST_PAGE })).toMatchObject({
      status: 500,
      code: 'internal',
      defined: true,
    })
    expect(logged).toEqual([{ fields: { path: 'accounts/list' }, message: 'a procedure failed' }])
    expect(failures).toEqual([])
  })

  it('answers a throw 500 internal, the answer and the log line free of its text', async () => {
    const { call, logged, failures } = await servedEntry({
      procedures: (os) =>
        stubProcedures(os, {
          list: os.accounts.list.handler(() => {
            throw new Error('a secret text')
          }),
        }),
    })
    const answer = await call('/rpc/accounts/list', { body: FIRST_PAGE })

    expect(answer).toMatchObject({ status: 500, code: 'internal', defined: true })
    expect(answer.text).not.toContain('a secret text')
    expect(logged).toEqual([{ fields: { path: 'accounts/list' }, message: 'a procedure failed' }])
    expect(JSON.stringify(logged)).not.toContain('a secret text')
    expect(failures).toEqual([])
  })

  it('passes a declared error of a procedure untouched', async () => {
    const { call, logged, bob } = await servedEntry({
      procedures: (os) =>
        stubProcedures(os, {
          ban: os.accounts.ban.handler(({ errors }) => {
            throw errors['own-account']({ message: 'own-account' })
          }),
        }),
    })

    expect(await call('/rpc/accounts/ban', { body: { id: bob.identity } })).toMatchObject({
      status: 409,
      code: 'own-account',
      defined: true,
    })
    expect(logged).toEqual([])
  })
})
