/** The gateway's outage in the restart step: how long it stays down, and the step's deadline. */

import { sleep } from './pacing'

/** The step gives the devices this long to come back once the down time is over. */
const RETURN_WINDOW_MS = 120_000

/** The old gateway's stop and the new one's start, as the restart step does them. */
export interface GatewayCycle<G> {
  /** Resolves once the old gateway has exited, which frees its port. */
  readonly stop: () => Promise<void>
  /**
   * Starts the new gateway and resolves once it answers; `heldUntil` is the instant (of the
   * outage's clock) the down time ended, from which the step's deadline is counted.
   */
  readonly start: (heldUntil: number) => Promise<G>
}

/**
 * Stops the old gateway and, once it has exited, keeps the port free for `downMs`, as a deploy
 * or a failover would, then starts the new one; with no down time it starts as soon as the old
 * one has exited. Resolves with what `start` resolved with.
 */
export async function outage<G>(
  { stop, start }: GatewayCycle<G>,
  downMs: number,
  now: () => number = () => performance.now(),
): Promise<G> {
  await stop()

  if (downMs > 0) await sleep(downMs)

  return start(now())
}

/** The instants of a restart, of one clock: the stop, and the end of the down time. */
export interface RestartTimes {
  readonly stoppedAt: number
  readonly heldUntil: number
  readonly downMs: number
}

/**
 * The step's deadline: 120 s for the devices to come back from the end of the down time, so it
 * never cuts their time to return; with no down time, 120 s from the stop, as without the
 * option.
 */
export function restartDeadline({ stoppedAt, heldUntil, downMs }: RestartTimes): number {
  return (downMs > 0 ? heldUntil : stoppedAt) + RETURN_WINDOW_MS
}
