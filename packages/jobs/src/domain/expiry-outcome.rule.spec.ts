import { describe, expect, it } from 'vitest'

import { afterExpiry } from './expiry-outcome.rule'

const NOW = new Date('2026-12-04T10:00:00Z')

describe('afterExpiry', () => {
  it.each([0, 4, 8])(
    'after %i expiries waits a minute, uses no retry and counts one more',
    (expiries) => {
      expect(afterExpiry({ failures: 2, expiries, now: NOW })).toEqual({
        status: 'waiting',
        runAt: new Date(NOW.getTime() + 60_000),
        failures: 2,
        expiries: expiries + 1,
        lastError: 'jobs:LEASE_EXPIRED',
      })
    },
  )

  it('gives up on the tenth expiry with jobs:LEASE_EXPIRED', () => {
    expect(afterExpiry({ failures: 2, expiries: 9, now: NOW })).toEqual({
      status: 'gave-up',
      finishedAt: NOW,
      failures: 2,
      expiries: 10,
      lastError: 'jobs:LEASE_EXPIRED',
    })
  })
})
