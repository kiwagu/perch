/**
 * The restart step's counts of the devices that come back: which ones never did, which ones the
 * catch-up with rows waits for once the welcomes are measured, and how many of those it counts as
 * not caught up at the end. A device's welcome is recorded when it comes (`welcomed`), apart from
 * where its socket stands later: a device welcomed and dropped again is never `not back`.
 */
import type { Standing } from './state'

/** How many devices had no welcome by the deadline: waiting, and never welcomed. */
export function notBack<S>(devices: ReadonlyMap<S, Standing>, welcomed: ReadonlySet<S>): number {
  return [...devices].filter(([sim, standing]) => standing === 'waiting' && !welcomed.has(sim))
    .length
}

/**
 * The devices that came back: those welcomed and not ended once the welcomes are measured (an
 * ended one counts as `ended`), whatever their socket stands as then.
 */
export function cameBack<S>(
  devices: ReadonlyMap<S, Standing>,
  welcomed: ReadonlySet<S>,
): ReadonlySet<S> {
  return new Set([...welcomed].filter((sim) => devices.get(sim) !== 'ended'))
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
