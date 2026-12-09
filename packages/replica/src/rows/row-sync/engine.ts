/**
 * A device's row sync of one organisation, run by the leading tab: it subscribes on every channel
 * up with the base as its inventory (cleared first when it is past the limit), applies what the
 * gateway sends unit by unit, checking the generation and the subscription again when it commits,
 * and, once the subscription is complete, sends the outbox one command in flight per row. An ack
 * closes its command; a refusal drops the command with every later one of its row and is told;
 * `not-subscribed` frees the slot until the next complete; a subscription the gateway ended
 * (`not-subscribed` with no command) is made again; one refused for any other reason stops the row
 * sync until the membership list replaces the space. It never writes a row itself: the writes of
 * every tab reach it through the outbox.
 */

import type { ResultAsync } from 'neverthrow'

import type { DataError } from '@workspace/data'

import { sameGeneration } from '../../protocol'
import { encodedSize } from '../fragments'
import { ROW_FRAME_BYTES, ROW_INVENTORY_LIMIT_BYTES } from '../limits'
import {
  encodeRowMessage,
  type RowClientMessage,
  type RowRefusalReason,
  type RowServerMessage,
  type RowsFrame,
  rowClientMessage,
} from '../messages'
import type { OutboxEntry } from '../row-local-store.port'

import { commandFrames } from './command-frames'
import type { RowSync, RowSyncOptions } from './contract'
import { UnitAssembly } from './unit-assembly'
import { Waiters } from './waiters'

export function createRowSync(options: RowSyncOptions): RowSync {
  return new DeviceRowSync(options)
}

/** The key of a row among the commands in flight. */
const rowKey = (table: string, id: string) => `${table}:${id}`

class DeviceRowSync implements RowSync {
  readonly #options: RowSyncOptions
  readonly #frameBytes: number
  readonly #limitBytes: number
  /** The current subscription's id; none before the first subscribe. */
  #sub: string | undefined
  #complete = false
  #stopped = false
  /** The gateway refused the subscription for good: nothing more until the space is replaced. */
  #refused = false
  /** Each row's command in flight, by row. */
  readonly #inFlight = new Map<string, string>()
  readonly #assembly = new UnitAssembly()
  /** Local work, one task at a time, in the order it came. */
  #work: Promise<void> = Promise.resolve()
  readonly #waiters = new Waiters()
  readonly #unlisten: Array<() => void> = []

  constructor(options: RowSyncOptions) {
    this.#options = options
    this.#frameBytes = options.frameBytes ?? ROW_FRAME_BYTES
    this.#limitBytes = options.inventoryLimitBytes ?? ROW_INVENTORY_LIMIT_BYTES
  }

  start(): void {
    const { transport } = this.#options

    this.#unlisten.push(
      transport.onChannel((state) => (state === 'up' ? this.#subscribe() : this.#down())),
      transport.onRowMessage((message) => this.#receive(message)),
    )
    this.#subscribe()
  }

  stop(): void {
    this.#stopped = true

    for (const unlisten of this.#unlisten.splice(0)) {
      unlisten()
    }

    this.#notify()
  }

  drain(): void {
    this.#enqueue(() => this.#drain())
  }

  async settled(timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs

    for (;;) {
      if (await this.#isSettled()) {
        return true
      }

      const left = deadline - Date.now()

      if (left <= 0 || this.#stopped) {
        return false
      }

      await this.#waiters.wait(left)
    }
  }

  unsent(): ResultAsync<number, DataError> {
    return this.#options.local.outbox().map((entries) => entries.length)
  }

  async #isSettled(): Promise<boolean> {
    if (!this.#complete || this.#inFlight.size > 0) {
      return false
    }

    const unsent = await this.unsent()

    return unsent.isOk() && unsent.value === 0
  }

  /** Subscribes anew: a new sub, its slots retired, the base as the inventory. */
  #subscribe(): void {
    if (this.#stopped || this.#refused) {
      return
    }

    const sub = crypto.randomUUID()

    this.#sub = sub
    this.#complete = false
    this.#inFlight.clear()
    this.#assembly.reset()
    this.#enqueue(async () => {
      const { local, region, generation, transport } = this.#options
      const inventory = await local.inventory()

      if (inventory.isErr() || this.#sub !== sub) {
        return
      }

      const message: RowClientMessage = {
        type: 'rows-subscribe',
        region,
        generation,
        sub,
        inventory: [...inventory.value],
      }

      if (encodedSize(encodeRowMessage(rowClientMessage, message)) <= this.#limitBytes) {
        transport.sendRow(message)

        return
      }

      // Past the limit: the device clears its rows of the organisation and subscribes empty.
      if ((await local.clearRows()).isOk() && this.#sub === sub) {
        transport.sendRow({ ...message, inventory: [] })
        this.#changed()
      }
    })
  }

  /** The channel went down: the subscription is no longer complete and nothing is in flight. */
  #down(): void {
    this.#complete = false
    this.#inFlight.clear()
    this.#assembly.reset()
    this.#notify()
  }

  #receive(message: RowServerMessage): void {
    const { region, generation } = this.#options

    if (
      this.#stopped ||
      message.region !== region ||
      message.sub !== this.#sub ||
      !sameGeneration(message.generation, generation)
    ) {
      return
    }

    switch (message.type) {
      case 'row-part': {
        const whole = this.#assembly.part(message)

        if (whole === 'broken') {
          this.#options.transport.reconnect()
        } else if (whole !== undefined) {
          this.#receive(whole)
        }

        return
      }
      case 'rows': {
        const frames = this.#assembly.frame(message)
        const sub = message.sub

        if (frames !== undefined) {
          this.#enqueue(() => this.#apply(sub, frames))
        }

        return
      }
      case 'row-ack':
        this.#enqueue(() => this.#acked(message.cid))

        return
      case 'row-refused':
        if (message.cid === undefined) {
          this.#ended(message.reason)
        } else {
          this.#enqueue(() => this.#refusedCommand(message.cid ?? '', message.reason))
        }
    }
  }

  async #apply(sub: string, frames: readonly RowsFrame[]): Promise<void> {
    // A retired subscription's unit changes nothing: checked here and in the store's lock.
    const current = () => !this.#stopped && this.#sub === sub
    const applied = current()
      ? await this.#options.local.applyUnit(
          frames.flatMap(({ upserts }) => upserts),
          frames.flatMap(({ removals }) => removals),
          current,
        )
      : undefined

    if (applied === undefined || !current()) {
      return
    }

    if (applied.isErr()) {
      this.#options.transport.reconnect()

      return
    }

    this.#retire(applied.value)

    // A pending delete of a row the gateway removed has done its work.
    const lost = applied.value.filter(({ op }) => op !== 'delete')

    if (lost.length > 0) {
      this.#options.onRefused({ reason: 'dropped', entries: lost })
    }

    this.#changed()

    if (frames.some(({ complete }) => complete) && this.#sub === sub) {
      this.#complete = true
      await this.#drain()
      this.#notify()
    }
  }

  async #acked(cid: string): Promise<void> {
    const key = this.#keyOf(cid)

    if (key === undefined) {
      return
    }

    if ((await this.#options.local.close(cid)).isOk()) {
      this.#inFlight.delete(key)
      this.#changed()
      await this.#drain()
    }
  }

  async #refusedCommand(cid: string, reason: RowRefusalReason): Promise<void> {
    const key = this.#keyOf(cid)
    const { local } = this.#options

    if (key === undefined) {
      return
    }

    this.#inFlight.delete(key)

    if (reason === 'not-subscribed') {
      // Kept queued: it goes again once a subscription is complete.
      this.#complete = false

      return
    }

    const entry = (await local.outbox()).unwrapOr([]).find((each) => each.cid === cid)

    if (entry === undefined) {
      return
    }

    if (reason === 'unknown-row' && entry.op === 'delete') {
      // The row is gone already: the delete has done its work.
      if ((await local.close(cid)).isErr()) {
        return
      }
    } else {
      const dropped = await local.dropPending(entry.table, entry.id)

      if (dropped.isOk()) {
        this.#options.onRefused({ reason, entries: dropped.value })
      }
    }

    this.#changed()
    await this.#drain()
  }

  /** The gateway ended the subscription: subscribe again, or, refused for good, stop. */
  #ended(reason: RowRefusalReason): void {
    if (reason === 'not-subscribed') {
      this.#subscribe()

      return
    }

    this.#refused = true
    this.#complete = false
    this.#inFlight.clear()
    this.#notify()
  }

  /** Sends the outbox, the first pending command of each row with none in flight, in order. */
  async #drain(): Promise<void> {
    const sub = this.#sub

    if (!this.#complete || this.#stopped || this.#refused || sub === undefined) {
      return
    }

    const outbox = await this.#options.local.outbox()

    if (outbox.isErr()) {
      return
    }

    const seen = new Set<string>()

    for (const entry of outbox.value) {
      const key = rowKey(entry.table, entry.id)

      if (seen.has(key)) {
        continue
      }

      seen.add(key)

      if (this.#inFlight.has(key)) {
        continue
      }

      if (!this.#complete || this.#sub !== sub || !this.#send(sub, entry)) {
        return
      }

      this.#inFlight.set(key, entry.cid)
    }
  }

  /** Sends `entry` under `sub`, in parts when it is larger than a frame; false when the channel is down. */
  #send(sub: string, entry: OutboxEntry): boolean {
    const { region, generation, transport } = this.#options

    return commandFrames({ region, generation, sub }, entry, this.#frameBytes).every((frame) =>
      transport.sendRow(frame),
    )
  }

  /** Frees the slots of commands that were dropped. */
  #retire(dropped: readonly OutboxEntry[]): void {
    for (const { cid } of dropped) {
      const key = this.#keyOf(cid)

      if (key !== undefined) {
        this.#inFlight.delete(key)
      }
    }
  }

  #keyOf(cid: string): string | undefined {
    return [...this.#inFlight].find(([, inFlight]) => inFlight === cid)?.[0]
  }

  #changed(): void {
    this.#options.onChanged()
    this.#notify()
  }

  #notify(): void {
    this.#waiters.wake()
  }

  #enqueue(task: () => Promise<void>): void {
    this.#work = this.#work.then(task).catch(() => {})
  }
}
