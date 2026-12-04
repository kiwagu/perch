import { describe, expect, it } from 'vitest'

import { afterFailure } from './failure-outcome.rule'

const NOW = new Date('2026-12-04T10:00:00Z')
const later = (ms: number): Date => new Date(NOW.getTime() + ms)
const failure = { code: 'mail:SEND_FAILED', terminal: false }

describe('afterFailure', () => {
  it.each([
    [0, 60_000],
    [1, 300_000],
    [2, 1_800_000],
    [3, 7_200_000],
    [4, 7_200_000],
  ])(
    'after %i failures waits the schedule pause, %i ms, and counts one more',
    (failures, pause) => {
      expect(afterFailure({ failures, expiries: 3, failure, now: NOW })).toEqual({
        status: 'waiting',
        runAt: later(pause),
        failures: failures + 1,
        expiries: 3,
        lastError: 'mail:SEND_FAILED',
      })
    },
  )

  it('gives up on the sixth failure with its code', () => {
    expect(afterFailure({ failures: 5, expiries: 0, failure, now: NOW })).toEqual({
      status: 'gave-up',
      finishedAt: NOW,
      failures: 6,
      expiries: 0,
      lastError: 'mail:SEND_FAILED',
    })
  })

  it('gives up at once on a terminal code', () => {
    expect(
      afterFailure({
        failures: 0,
        expiries: 1,
        failure: { code: 'jobs:PAYLOAD_INVALID', terminal: true },
        now: NOW,
      }),
    ).toEqual({
      status: 'gave-up',
      finishedAt: NOW,
      failures: 1,
      expiries: 1,
      lastError: 'jobs:PAYLOAD_INVALID',
    })
  })
})
