import { describe, expect, it } from 'vitest'

import { limitRefusal, refused } from './console-refusal'

describe('the console refusals', () => {
  it('refuses with a code', () => {
    expect(refused('account-gone')).toEqual({ kind: 'refused', code: 'account-gone' })
  })

  it('says when to ask again after a mail past its allowance, in whole seconds from one', () => {
    expect(limitRefusal({ retryAfterMs: 300 })).toEqual({ kind: 'rate-limited', retryAfter: 1 })
    expect(limitRefusal({ retryAfterMs: 6_001 })).toEqual({ kind: 'rate-limited', retryAfter: 7 })
  })
})
