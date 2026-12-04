import { JOB_CODES, JOB_LIMITS, type JobNext } from './job'

/**
 * Where a lost attempt (its lease expired with nothing recorded) leaves its job: waiting a minute,
 * with no retry used, or given up on the last expiry, which stops a job that brings its worker down
 * every time.
 */
export function afterExpiry(input: {
  readonly failures: number
  readonly expiries: number
  readonly now: Date
}): JobNext {
  const expiries = input.expiries + 1
  const counters = { failures: input.failures, expiries, lastError: JOB_CODES.leaseExpired }

  if (expiries >= JOB_LIMITS.maxExpiries) {
    return { status: 'gave-up', finishedAt: input.now, ...counters }
  }

  return {
    status: 'waiting',
    runAt: new Date(input.now.getTime() + JOB_LIMITS.expiryPauseMs),
    ...counters,
  }
}
