/**
 * The restart step's catch-up with rows: which devices it waits for once the welcomes are
 * measured, and how many of them it counts as not caught up at the end.
 */
import type { Standing } from './state'

/** The devices that came back: those standing `back` once the welcomes are measured. */
export function cameBack<S>(devices: ReadonlyMap<S, Standing>): ReadonlySet<S> {
  return new Set([...devices].filter(([, standing]) => standing === 'back').map(([sim]) => sim))
}

/**
 * How many of the devices in `back` are not caught up: each is counted from where it stands now,
 * caught up only while it stands back with the rows of its current socket complete. A device
 * that came back and then closed (waiting again) or was ended before that counts, whatever an
 * earlier socket had completed.
 */
export function notCaughtUp<S>(
  back: ReadonlySet<S>,
  devices: ReadonlyMap<S, Standing>,
  rowComplete: (sim: S) => boolean,
): number {
  return [...back].filter((sim) => devices.get(sim) !== 'back' || !rowComplete(sim)).length
}
