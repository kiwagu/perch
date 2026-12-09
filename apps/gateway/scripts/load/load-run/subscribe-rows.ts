/** A simulated device's subscription to its organisation's rows, on its current socket. */

import type { MembershipGeneration } from '@workspace/replica/protocol'

import type { RowSubscription } from '../device-rows'
import type { LoadDevice } from '../load-device'

import type { Sim } from './state'

/**
 * Subscribes `sim`'s rows on `device` under `generation` with what the sim holds. The sim is
 * caught up once this subscription completes; a later subscription replaces it, so the
 * completion of an earlier one, on an earlier socket, never counts.
 */
export function subscribeRows(
  sim: Sim,
  device: LoadDevice,
  generation: MembershipGeneration,
): RowSubscription {
  const rows = device.rowSubscribe(sim.region, generation, sim.inventory)

  sim.rows = rows
  sim.rowComplete = false
  rows.rowsComplete().then(
    () => {
      if (sim.rows === rows) sim.rowComplete = true
    },
    () => undefined,
  )

  return rows
}
