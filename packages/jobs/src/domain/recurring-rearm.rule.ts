import type { JobNext, RecurringSchedule } from './job'
import { nextSlot } from './recurring-slot.rule'

/**
 * Where an ending leaves a recurring job, which never stays finished: done or given up, it waits
 * again with both counters reset, at its next slot or, when it asks to run again, now (a give-up
 * keeps its code). A retry stays as it is.
 */
export function rearmRecurring(
  next: JobNext,
  input: { readonly schedule: RecurringSchedule; readonly now: Date; readonly again: boolean },
): JobNext {
  if (next.status === 'waiting') {
    return next
  }

  const runAt = input.again ? input.now : nextSlot(input.schedule, input.now)
  const rearmed = { status: 'waiting', runAt, failures: 0, expiries: 0 } as const

  return next.lastError === undefined ? rearmed : { ...rearmed, lastError: next.lastError }
}
