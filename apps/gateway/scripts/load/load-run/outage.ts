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
 * Stops the old gateway, keeps the port free for `downMs` from the moment it has exited, as a
 * deploy or a failover would, then starts the new one; with no down time it starts at once.
 * Resolves with what `start` resolved with.
 */
export async function outage<G>({ stop, start }: GatewayCycle<G>, downMs: number): Promise<G> {
  await stop()

  if (downMs > 0) await sleep(downMs)

  return start()
}

/**
 * The step's deadline, counted from the stop: the down time, then 120 s for the devices to come
 * back, so a long down time never cuts their time to return.
 */
export function restartDeadlineMs(downMs: number): number {
  return downMs + RETURN_WINDOW_MS
}
