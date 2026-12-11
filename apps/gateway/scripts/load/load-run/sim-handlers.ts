/** What a simulated device does with what its socket delivers, on its first open and after. */

import type { DeviceHandlers } from '../load-device'

import type { Run, Sim } from './state'
import { subscribeRows } from './subscribe-rows'

/**
 * The wait of a device's open for its first snapshot and its rows' `complete`, which its
 * handlers and its subscription settle: the device is open once both came.
 */
export interface Opening {
  snapshotted: boolean
  rowsComplete: boolean
  resolve: () => void
  reject: (cause: Error) => void
}

/** A new opening, and the promise that resolves when both its snapshot and its rows came. */
export function awaitOpen(): { opening: Opening; waiting: Promise<void> } {
  const opening: Opening = {
    snapshotted: false,
    rowsComplete: false,
    resolve: () => undefined,
    reject: () => undefined,
  }
  const waiting = new Promise<void>((resolve, reject) => {
    opening.resolve = resolve
    opening.reject = reject
  })

  // The timer can fire before the open resolves and the wait begins: no unhandled rejection.
  waiting.catch(() => undefined)

  return { opening, waiting }
}

/** Records that `part` of the opening came; resolves the wait once both did. */
export function cameFor(opening: Opening, part: 'snapshotted' | 'rowsComplete'): void {
  opening[part] = true

  if (opening.snapshotted && opening.rowsComplete) opening.resolve()
}

/** Takes a closed device out of the live counts and stops its writing. */
export function retire(run: Run, sim: Sim): void {
  if (sim.retired) return

  sim.retired = true
  clearTimeout(sim.timer)
  run.live.set(sim.region, (run.live.get(sim.region) ?? 1) - 1)
}

/**
 * The handlers of `sim`'s socket. While `opening` is given and the device is not open yet (its
 * snapshot and its rows have not both come), a problem or a close fails the open's wait;
 * otherwise a problem is counted as an error and a close retires the device, or, once the
 * gateway's restart has begun, starts its reconnect. The handlers of a socket opened again
 * after a restart are given no opening. A row that reaches a caught-up device is a delivery of
 * the command that wrote it, until the restart. An open device the gateway asks to subscribe its
 * rows again subscribes them again on the same socket; any other refusal of its rows is a problem.
 */
export function simHandlers(run: Run, sim: Sim, opening?: Opening): DeviceHandlers {
  const { counters, book } = run
  const open = (): boolean => opening === undefined || (opening.snapshotted && opening.rowsComplete)

  /** Counts a problem of an open device, or fails the wait for its open. */
  const trouble = (text: string): void => {
    if (open()) counters.errors++
    else opening?.reject(new Error(text))
  }

  return {
    onUpdates: (message, at) => {
      // The arrival is the fan-out's end, until the restart: the epochs are final by then.
      if (!message.snapshot && !run.restart) book.received(message.region, message.head, at)

      sim.imports = sim.imports.then(() =>
        sim.doc.importRemote(message.bytes, message.head).match(
          () => {
            if (message.snapshot && opening) cameFor(opening, 'snapshotted')
          },
          (error) => trouble(`import failed: ${error.code} ${error.message}`),
        ),
      )
      // A throw must not break the chain: the next updates still import.
      sim.imports = sim.imports.catch(() => {
        counters.errors++
      })
    },
    onAck: (message, at) => {
      book.acked(sim.label, message.batch, message.region, message.head, at)

      if (message.compact) {
        counters.asked++
        sim.device?.compact(
          sim.region,
          message.head,
          new Uint8Array(sim.doc.doc.export({ mode: 'snapshot' })),
        )
      }
    },
    onCompaction: (message) => {
      if (message.outcome === 'accepted') counters.accepted++
      else counters.other++
    },
    onReject: (message) => {
      counters.errors++
      counters.firstReject ??= `${message.reason} (${message.detail})`
    },
    onRows: (message, at, live) => {
      if (!live || run.restart) return

      for (const { table, id, version } of message.upserts) {
        book.receivedRow(`${table}:${id}`, version, sim.label, at)
      }
    },
    onRowAck: (message, at) => {
      book.rowAcked(sim.label, message.cid, at)
    },
    onRowRefused: (message) => {
      if (message.cid !== undefined) {
        counters.errors++
        counters.firstReject ??= `${message.reason} (row command ${message.cid})`

        return
      }

      const { device, generation, rows } = sim

      // A write's commit went unknown: the gateway asks the open device to subscribe its rows
      // again. It does on the same socket with what it holds, and writes and counts as a reader
      // again once that subscription completes.
      if (
        open() &&
        message.reason === 'not-subscribed' &&
        message.sub === rows?.sub &&
        device !== undefined &&
        generation !== undefined
      ) {
        subscribeRows(sim, device, generation)

        return
      }

      trouble(`its rows were refused: ${message.reason}`)
    },
    onError: trouble,
    onClose: (code) => {
      if (!open()) {
        trouble(`closed with ${code} before its snapshot and its rows came`)
      } else if (!run.closing) {
        if (run.restart) {
          run.restart.onClose(sim, code)
        } else {
          counters.closes++
          retire(run, sim)
        }
      }
    },
  }
}
