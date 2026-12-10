import { describe, expect, it } from 'vitest'

import { identityIdFactory } from '@workspace/ids'

import { isOwnAccount } from './own-account.rule'

describe('isOwnAccount', () => {
  it("is the operator's own account when the identity is the operator's", () => {
    const operator = identityIdFactory.create()

    expect(isOwnAccount(operator, operator)).toBe(true)
  })

  it('is not when the identity is another account', () => {
    expect(isOwnAccount(identityIdFactory.create(), identityIdFactory.create())).toBe(false)
  })
})
