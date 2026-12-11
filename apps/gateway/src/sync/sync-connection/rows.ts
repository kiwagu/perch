/**
 * The row side of a welcomed device's connection: its subscribes and commands go to the row hub,
 * which judges them in the organisation's turn and answers the device itself on this socket. A
 * command larger than a frame comes in parts, put back together before it goes to the hub; one
 * unit of parts is gathered at a time. The hub's frames go on only as the socket takes them: a
 * frame the socket queued holds the next one back until the socket drained, and a frame it
 * dropped closes the connection.
 */

import { match } from 'ts-pattern'

import { sameGeneration } from '@workspace/replica/protocol'
import {
  decodeRowMessage,
  encodeRowMessage,
  PartAssembly,
  type RowClientMessage,
  type RowPart,
  rowClientMessage,
  rowServerMessage,
  type SubscriptionRef,
} from '@workspace/replica/rows'
import type { RowHub, RowSubscriber } from '@workspace/replica/server'

/** What the row side may do with its connection. */
export interface DeviceRowsHost {
  /** The welcomed device's identity. */
  identity(): string
  /** Hands `text` to the socket: 0 when it dropped it, -1 when it queued it, else the bytes sent. */
  send(text: string): number
  /** Closes the connection, the device to connect again, for `reason`. */
  close(reason: string): void
}

export class DeviceRows implements RowSubscriber {
  readonly id = crypto.randomUUID()
  readonly #hub: Pick<RowHub, 'subscribe' | 'command' | 'forget'>
  readonly #host: DeviceRowsHost
  /** Those waiting for the socket to drain what it queued. */
  readonly #drains: Array<() => void> = []
  #assembly = new PartAssembly()
  /** The subscription whose parts `#assembly` gathers. */
  #assembling: SubscriptionRef | undefined
  /** The socket queued the last frame and has not drained since. */
  #queued = false

  constructor(hub: Pick<RowHub, 'subscribe' | 'command' | 'forget'>, host: DeviceRowsHost) {
    this.#hub = hub
    this.#host = host
  }

  get identity(): string {
    return this.#host.identity()
  }

  /** Hands a row message of the device to the hub; answers false when it breaks the protocol. */
  serve(message: RowClientMessage): boolean {
    return match(message)
      .with({ type: 'rows-subscribe' }, (subscribe) => {
        this.#hub.subscribe(this, subscribe)

        return true
      })
      .with({ type: 'row-command' }, (command) => {
        this.#hub.command(this, command)

        return true
      })
      .with({ type: 'row-part' }, (part) => this.#gather(part))
      .exhaustive()
  }

  send(message: Parameters<RowSubscriber['send']>[0]): 'sent' | 'queued' | 'dropped' {
    const sent = this.#host.send(encodeRowMessage(rowServerMessage, message))

    this.#queued = sent === -1

    return sent === 0 ? 'dropped' : sent === -1 ? 'queued' : 'sent'
  }

  drained(): Promise<void> {
    return this.#queued
      ? new Promise((resolve) => {
          this.#drains.push(resolve)
        })
      : Promise.resolve()
  }

  /** The socket sent what it had queued. */
  drain(): void {
    this.#queued = false

    for (const resolve of this.#drains.splice(0)) {
      resolve()
    }
  }

  close(reason: string): void {
    this.#host.close(reason)
  }

  /** The connection closed: the hub stops every subscription of it. */
  closed(): void {
    this.#hub.forget(this.id)
  }

  /** Takes a part of a command; the whole goes to the hub once its last part came. */
  #gather(part: RowPart): boolean {
    const ref = { generation: part.generation, sub: part.sub }

    // A part of another subscription starts over: one unit is gathered at a time.
    if (
      this.#assembling === undefined ||
      this.#assembling.sub !== ref.sub ||
      !sameGeneration(this.#assembling.generation, ref.generation)
    ) {
      this.#assembly = new PartAssembly()
      this.#assembling = ref
    }

    const whole = this.#assembly.take(part, ref)

    if (whole === undefined) {
      return true
    }

    const decoded = decodeRowMessage(rowClientMessage, new TextDecoder().decode(whole))

    return decoded.isOk() && decoded.value.type !== 'row-part' && this.serve(decoded.value)
  }
}
