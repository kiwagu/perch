import type { RecurringSchedule } from './job'

/**
 * The first slot of `schedule` strictly after `now`. A recurring job runs once for every slot it
 * missed, then waits for this one.
 */
export function nextSlot(schedule: RecurringSchedule, now: Date): Date {
  const since = now.getTime() - schedule.offsetMs
  const slots = Math.floor(since / schedule.everyMs) + 1

  return new Date(slots * schedule.everyMs + schedule.offsetMs)
}
