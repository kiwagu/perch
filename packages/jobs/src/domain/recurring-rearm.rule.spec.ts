import { describe, expect, it } from 'vitest'

import type { JobNext } from './job'
import { rearmRecurring } from './recurring-rearm.rule'

const DAILY = { everyMs: 86_400_000, offsetMs: 10_800_000 }
const NOW = new Date('2026-12-04T10:00:00Z')
const NEXT_SLOT = new Date('2026-12-05T03:00:00Z')

const done: JobNext = { status: 'done', finishedAt: NOW, failures: 2, expiries: 1 }
const gaveUp: JobNext = {
  status: 'gave-up',
  finishedAt: NOW,
  failures: 6,
  expiries: 0,
  lastError: 'mail:SEND_FAILED',
}

describe('rearmRecurring', () => {
  it('sets a done recurring job waiting at its next slot with both counters reset', () => {
    expect(rearmRecurring(done, { schedule: DAILY, now: NOW, again: false })).toEqual({
      status: 'waiting',
      runAt: NEXT_SLOT,
      failures: 0,
      expiries: 0,
    })
  })

  it('sets a done recurring job waiting now when it asks to run again', () => {
    expect(rearmRecurring(done, { schedule: DAILY, now: NOW, again: true })).toEqual({
      status: 'waiting',
      runAt: NOW,
      failures: 0,
      expiries: 0,
    })
  })

  it('re-arms a recurring job that gave up at its next slot, counters reset, its code kept', () => {
    expect(rearmRecurring(gaveUp, { schedule: DAILY, now: NOW, again: false })).toEqual({
      status: 'waiting',
      runAt: NEXT_SLOT,
      failures: 0,
      expiries: 0,
      lastError: 'mail:SEND_FAILED',
    })
  })

  it('leaves a retry as it is', () => {
    const retry: JobNext = {
      status: 'waiting',
      runAt: new Date(NOW.getTime() + 60_000),
      failures: 1,
      expiries: 0,
      lastError: 'x:Y',
    }

    expect(rearmRecurring(retry, { schedule: DAILY, now: NOW, again: false })).toEqual(retry)
  })
})
