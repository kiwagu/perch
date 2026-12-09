/**
 * A subscription's outbound queue and its sender. A step in the tenant's turn only queues the
 * units it computed and returns; the sender sends them after the turn, first in first out, one
 * frame at a time, never interleaving two units. It sends a frame only once the socket drained
 * the one before when that one was queued, closes the subscriber when a drain does not come within
 * the stall time or the socket dropped a frame, and tells each unit once its last frame was handed
 * to the socket.
 */

import type { Clock } from '../../clock'
import { ROW_UNIT_STALL_MS } from '../../rows'

import type { Unit } from './units'
import { wireOf } from './units'

/** A connection the row hub sends to: the socket's answer to a frame, and its drain. */
export interface RowSubscriber {
  readonly id: string
  readonly identity: string
  /** Hands a message to the socket: taken at once, queued behind what it still sends, or dropped. */
  send(message: Parameters<typeof wireOf>[0]): 'sent' | 'queued' | 'dropped'
  /** Resolves once the socket sent what it queued. */
  drained(): Promise<void>
  close(reason: string): void
}

interface Queued {
  readonly unit: Unit
  readonly handedOver: () => void
}

export class Outbound {
  readonly #subscriber: RowSubscriber
  readonly #clock: Clock
  readonly #frameBytes: number
  readonly #queue: Queued[] = []
  #running = false
  #stopped = false
  /** The socket queued the last frame: the next one waits for its drain. */
  #draining = false

  constructor(subscriber: RowSubscriber, clock: Clock, frameBytes: number) {
    this.#subscriber = subscriber
    this.#clock = clock
    this.#frameBytes = frameBytes
  }

  /** Queues `unit`; `handedOver` runs once its last frame was handed to the socket. */
  enqueue(unit: Unit, handedOver: () => void): void {
    if (!this.#stopped) {
      this.#queue.push({ unit, handedOver })
      void this.#run()
    }
  }

  /** Sends nothing more: the unsent rest of the current unit and every queued unit go. */
  stop(): void {
    this.#stopped = true
    this.#queue.length = 0
  }

  async #run(): Promise<void> {
    if (this.#running) {
      return
    }

    this.#running = true

    try {
      while (!this.#stopped && this.#queue.length > 0) {
        const next = this.#queue[0]

        if (next === undefined || !(await this.#send(next.unit))) {
          return
        }

        this.#queue.shift()
        next.handedOver()
      }
    } finally {
      this.#running = false
    }
  }

  /** Hands every frame of `unit` to the socket; false once the sender stopped on the way. */
  async #send(unit: Unit): Promise<boolean> {
    for (const frame of unit.frames) {
      for (const wire of wireOf(frame, this.#frameBytes)) {
        if (this.#draining && !(await this.#drainedInTime())) {
          this.#end('stalled')

          return false
        }

        if (this.#stopped) {
          return false
        }

        const outcome = this.#subscriber.send(wire)

        if (outcome === 'dropped') {
          this.#end('dropped')

          return false
        }

        this.#draining = outcome === 'queued'
      }
    }

    return !this.#stopped
  }

  /** Whether the socket drained within the stall time. */
  async #drainedInTime(): Promise<boolean> {
    let cancel = (): void => {}
    const stalled = new Promise<boolean>((resolve) => {
      cancel = this.#clock.schedule(ROW_UNIT_STALL_MS, () => resolve(false))
    })
    const drained = await Promise.race([this.#subscriber.drained().then(() => true), stalled])

    cancel()
    this.#draining = !drained

    return drained
  }

  #end(reason: string): void {
    this.stop()
    this.#subscriber.close(reason)
  }
}
