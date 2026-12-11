/**
 * The row side of a simulated device: its subscriptions on one socket, the units it applies to
 * each subscription's inventory and hands to its handlers, and the wait for each subscription's
 * `complete`. A subscription belongs to the socket it was sent on: a refusal of it, a problem of
 * that socket or its close ends its wait, and a later socket's subscriptions wait on their own.
 */

import type { MembershipGeneration } from '@workspace/replica/protocol'
import {
  decodeRowMessage,
  type OutboxEntry,
  PartAssembly,
  type RowClientMessage,
  type RowServerMessage,
  type RowsFrame,
  rowServerMessage,
} from '@workspace/replica/rows'

import type { RowInventory } from './row-inventory'

export type RowReceived<T extends RowServerMessage['type']> = Extract<
  RowServerMessage,
  { readonly type: T }
>

/** What a device does with the row messages it takes. */
export interface RowHandlers {
  /**
   * Each frame of a unit, once the unit's last frame came and the unit was applied; `at` is
   * `performance.now()` when that last frame arrived, and `live` says the subscription had
   * completed before this unit (a write's fan-out, not the subscribe's answer).
   */
  readonly onRows: (message: RowsFrame, at: number, live: boolean) => void
  readonly onRowAck: (message: RowReceived<'row-ack'>, at: number) => void
  /** A refused command (with its `cid`) or a refused or ended subscription (without one). */
  readonly onRowRefused: (message: RowReceived<'row-refused'>) => void
}

/** A subscription of a device to the rows of one region. */
export interface RowSubscription {
  readonly region: string
  readonly generation: MembershipGeneration
  readonly sub: string
  /** Resolves on the answer's `complete`; rejects on the subscription's refusal, a problem or a close. */
  rowsComplete(): Promise<void>
}

/** The wait for a subscription's `complete`, and what settles it. */
interface Completion {
  readonly promise: Promise<void>
  readonly resolve: () => void
  readonly reject: (cause: Error) => void
}

interface Held {
  readonly subscription: RowSubscription
  readonly inventory: RowInventory
  readonly done: Completion
  completed: boolean
  /** The frames of the unit under way, until its last one comes. */
  unit: { readonly id: string; readonly frames: RowsFrame[] } | undefined
}

function completion(): Completion {
  let resolve: () => void = () => undefined
  let reject: (cause: Error) => void = () => undefined
  const promise = new Promise<void>((resolved, rejected) => {
    resolve = resolved
    reject = rejected
  })

  // Nobody may wait: a refusal or a close must not surface as an unhandled rejection.
  promise.catch(() => undefined)

  return { promise, resolve, reject }
}

const sameGeneration = (a: MembershipGeneration, b: MembershipGeneration): boolean =>
  a.at === b.at && a.id === b.id

export class DeviceRows {
  readonly #handlers: RowHandlers
  readonly #held = new Map<string, Held>()
  readonly #assembly = new PartAssembly()
  readonly #decoder = new TextDecoder()

  constructor(handlers: RowHandlers) {
    this.#handlers = handlers
  }

  /** A new subscription to `region` with what `inventory` holds, and the message that asks for it. */
  subscribe(
    region: string,
    generation: MembershipGeneration,
    inventory: RowInventory,
  ): { readonly subscription: RowSubscription; readonly message: RowClientMessage } {
    const sub = crypto.randomUUID()
    const done = completion()

    const subscription: RowSubscription = {
      region,
      generation,
      sub,
      rowsComplete: () => done.promise,
    }

    this.#held.set(sub, { subscription, inventory, done, completed: false, unit: undefined })

    return {
      subscription,
      message: { type: 'rows-subscribe', region, generation, sub, inventory: inventory.entries() },
    }
  }

  /** The message that sends `entry` under `subscription`. */
  command(subscription: RowSubscription, entry: OutboxEntry): RowClientMessage {
    const { region, generation, sub } = subscription

    return {
      type: 'row-command',
      region,
      generation,
      sub,
      ...entry,
      sets: [...entry.sets],
      documents: [...entry.documents],
    }
  }

  /** Takes a row message that arrived at `at`. A message of a subscription not held is dropped. */
  take(message: RowServerMessage, at: number): void {
    const held = this.#held.get(message.sub)

    if (held === undefined || !sameGeneration(held.subscription.generation, message.generation)) {
      return
    }

    switch (message.type) {
      case 'rows':
        this.#frame(held, message, at)
        break
      case 'row-ack':
        this.#handlers.onRowAck(message, at)
        break
      case 'row-refused':
        if (message.cid === undefined) {
          this.#held.delete(message.sub)
          held.done.reject(new Error(`rows of ${message.region} refused: ${message.reason}`))
        }

        this.#handlers.onRowRefused(message)
        break
      case 'row-part': {
        const whole = this.#assembly.take(message, held.subscription)

        if (whole !== undefined) {
          decodeRowMessage(rowServerMessage, this.#decoder.decode(whole)).match(
            (inner) => {
              if (inner.type !== 'row-part') this.take(inner, at)
            },
            (error) => this.fail(new Error(`a row part does not decode: ${error.message}`)),
          )
        }

        break
      }
    }
  }

  /**
   * Ends the wait of every subscription still waiting with `cause`, a problem or a close; a
   * subscription that completed goes on taking its units.
   */
  fail(cause: Error): void {
    for (const held of this.#held.values()) {
      held.done.reject(cause)
    }
  }

  #frame(held: Held, frame: RowsFrame, at: number): void {
    const unit =
      held.unit?.id === frame.unit ? held.unit : { id: frame.unit, frames: [] as RowsFrame[] }

    unit.frames.push(frame)
    held.unit = frame.last ? undefined : unit

    if (!frame.last) return

    const live = held.completed

    for (const each of unit.frames) {
      held.inventory.apply(each.upserts, each.removals)
    }

    for (const each of unit.frames) {
      this.#handlers.onRows(each, at, live)
    }

    if (unit.frames.some(({ complete }) => complete)) {
      held.completed = true
      held.done.resolve()
    }
  }
}
