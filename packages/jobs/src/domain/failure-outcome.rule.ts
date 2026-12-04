import { JOB_LIMITS, type JobFailure, type JobNext } from './job'

/**
 * Where a failed attempt leaves its job: waiting for the schedule's next pause, or given up on its
 * last failure or a terminal code. The failure is counted once; lost attempts are left as they are.
 */
export function afterFailure(input: {
  readonly failures: number
  readonly expiries: number
  readonly failure: JobFailure
  readonly now: Date
}): JobNext {
  const failures = input.failures + 1
  const pause = JOB_LIMITS.retryPausesMs[input.failures]
  const counters = { failures, expiries: input.expiries, lastError: input.failure.code }

  if (input.failure.terminal || failures >= JOB_LIMITS.maxFailures || pause === undefined) {
    return { status: 'gave-up', finishedAt: input.now, ...counters }
  }

  return { status: 'waiting', runAt: new Date(input.now.getTime() + pause), ...counters }
}
