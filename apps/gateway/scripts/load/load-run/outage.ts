/** The gateway's outage in the restart step: how long it stays down, and the step's deadline. */

import { sleep } from './pacing'

/** The step gives the devices this long to come back once the down time is over. */
const RETURN_WINDOW_MS = 120_000

/** The old gateway's stop and the new one's start, as the restart step does them. */
export interface GatewayCycle<G> {
  /** Resolves once the old gateway has exited, which frees its port. */
  readonly stop: () => Promise<void>
  /** Starts the new gateway and resolves once it answers. */
  readonly start: () => Promise<G>
}

/**
 * Stops the old gateway and keeps the port free for `downMs` counted from the stop, as a deploy
 * or a failover would, then starts the new one: once the down time is over and the old gateway
 * has exited, whichever comes later. With no down time it starts as soon as the old one has
 * exited. Resolves with what `start` resolved with.
 */
export async function outage<G>({ stop, start }: GatewayCycle<G>, downMs: number): Promise<G> {
  // The down time runs beside the old gateway's exit, so the outage the devices see is the
  // down time whenever the exit takes less, and the deadline counted from the stop holds.
  const down = downMs > 0 ? sleep(downMs) : undefined

  await stop()

  if (down) await down

  return start()
}

/**
 * The step's deadline, counted from the stop: the down time, then 120 s for the devices to come
 * back, so a long down time never cuts their time to return. An old gateway that takes longer
 * than the down time to exit (5 s at most) shortens that window by the difference, as it does
 * with no down time.
 */
export function restartDeadlineMs(downMs: number): number {
  return downMs + RETURN_WINDOW_MS
}
