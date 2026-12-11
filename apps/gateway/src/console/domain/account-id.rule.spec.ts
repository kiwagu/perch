import { describe, expect, it } from 'vitest'

import { device_sessionIdFactory, identityIdFactory } from '@workspace/ids'

import { accountIdOf } from './account-id.rule'

describe('accountIdOf', () => {
  it('answers the identity an issued id names', () => {
    const identity = identityIdFactory.create()

    expect(accountIdOf(identity)).toBe(identity)
  })

  it('answers none for a text of another form, which names no account', () => {
    expect(accountIdOf(device_sessionIdFactory.create())).toBeUndefined()
    expect(accountIdOf('x')).toBeUndefined()
    expect(accountIdOf('')).toBeUndefined()
    expect(accountIdOf('a'.repeat(64))).toBeUndefined()
  })
})
