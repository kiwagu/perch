/**
 * A device's end of the gateway's sync WebSocket, as the smoke test drives it: it sends
 * client messages and takes the server's messages strictly in the order they came. A row
 * message (decoded first, its parts put back together) goes to an inbox of its own, so the
 * region messages keep their order among themselves and the row messages theirs.
 */

import {
  type ClientMessage,
  clientMessage,
  decodeMessage,
  encodeMessage,
  type MembershipGeneration,
  type ServerMessage,
  serverMessage,
} from '@workspace/replica/protocol'
import {
  decodeRowMessage,
  encodeRowMessage,
  type InventoryEntry,
  type OutboxEntry,
  PartAssembly,
  type RowServerMessage,
  type RowsFrame,
  rowClientMessage,
  rowServerMessage,
} from '@workspace/replica/rows'

type Received<T extends ServerMessage['type']> = Extract<ServerMessage, { readonly type: T }>

type RowReceived<T extends RowServerMessage['type']> = Extract<
  RowServerMessage,
  { readonly type: T }
>

/** A subscription of the device to the rows of a region. */
export interface SmokeRowSubscription {
  readonly region: string
  readonly generation: MembershipGeneration
  readonly sub: string
}

export interface Closed {
  readonly code: number
  readonly reason: string
}

function isOf<T extends ServerMessage['type']>(
  message: ServerMessage,
  type: T,
): message is Received<T> {
  return message.type === type
}

function isRowOf<T extends RowServerMessage['type']>(
  message: RowServerMessage,
  type: T,
): message is RowReceived<T> {
  return message.type === type
}

function describe(message: ServerMessage): string {
  return message.type === 'error' ? `error ${message.code} (${message.message})` : message.type
}

export class SmokeDevice {
  readonly #socket: WebSocket
  readonly #inbox: ServerMessage[] = []
  readonly #rowInbox: RowServerMessage[] = []
  readonly #assembly = new PartAssembly()
  readonly #wakers: Array<() => void> = []
  readonly #opened: Promise<void>
  /** Settles with the close code and reason once the socket closed. */
  readonly closed: Promise<Closed>
  #closedWith: Closed | undefined
  #problem: string | undefined

  private constructor(socket: WebSocket, url: string) {
    this.#socket = socket
    this.#opened = new Promise((resolve, reject) => {
      socket.addEventListener('open', () => resolve())
      socket.addEventListener('error', () => reject(new Error(`could not open ${url}`)))
    })
    this.closed = new Promise((resolve) => {
      socket.addEventListener('close', (event) => {
        this.#closedWith = { code: event.code, reason: event.reason }
        resolve(this.#closedWith)
        this.#wake()
      })
    })
    socket.addEventListener('message', (event) => {
      const data: unknown = event.data

      if (typeof data === 'string') {
        const row = decodeRowMessage(rowServerMessage, data)

        if (row.isOk()) {
          this.#takeRow(row.value)
          this.#wake()

          return
        }

        decodeMessage(serverMessage, data).match(
          (message) => this.#inbox.push(message),
          (error) => {
            this.#problem = `the server sent a message the protocol refuses: ${error.message}`
          },
        )
      } else {
        this.#problem = 'the server sent a binary message'
      }

      this.#wake()
    })
  }

  /** Opens a socket to the gateway's sync endpoint. */
  static async open(url: string): Promise<SmokeDevice> {
    const device = new SmokeDevice(new WebSocket(url), url)

    await device.#opened

    return device
  }

  send(message: ClientMessage): void {
    this.#socket.send(encodeMessage(clientMessage, message))
  }

  /** The next message the server sent, which must be of `type`. */
  async next<T extends ServerMessage['type']>(type: T): Promise<Received<T>> {
    const message = await this.#shift(this.#inbox, type)

    if (isOf(message, type)) {
      return message
    }

    throw new Error(`expected ${type}, received ${describe(message)}`)
  }

  /** The next row message the server sent, which must be of `type`. */
  async nextRow<T extends RowServerMessage['type']>(type: T): Promise<RowReceived<T>> {
    const message = await this.#shift(this.#rowInbox, type)

    if (isRowOf(message, type)) {
      return message
    }

    throw new Error(`expected ${type}, received ${message.type}`)
  }

  /** The `rows` frames of a subscribe's answer, up to and with the one that says it is complete. */
  async rowsUntilComplete(): Promise<RowsFrame[]> {
    const frames: RowsFrame[] = []

    for (;;) {
      const frame = await this.nextRow('rows')

      frames.push(frame)

      if (frame.complete) {
        return frames
      }
    }
  }

  /** Subscribes to the rows of `region` under `generation`, holding `inventory`. */
  rowSubscribe(
    region: string,
    generation: MembershipGeneration,
    inventory: readonly InventoryEntry[] = [],
  ): SmokeRowSubscription {
    const subscription = { region, generation, sub: crypto.randomUUID() }

    this.#socket.send(
      encodeRowMessage(rowClientMessage, {
        type: 'rows-subscribe',
        ...subscription,
        inventory: [...inventory],
      }),
    )

    return subscription
  }

  /** Sends `entry` as a row command under `subscription`. */
  rowCommand(subscription: SmokeRowSubscription, entry: OutboxEntry): void {
    this.#socket.send(
      encodeRowMessage(rowClientMessage, {
        type: 'row-command',
        ...subscription,
        ...entry,
        sets: [...entry.sets],
        documents: [...entry.documents],
      }),
    )
  }

  /** Subscribes to `region` from nothing: the server answers with its snapshot. */
  subscribe(region: string): void {
    this.send({ type: 'subscribe', region, vv: null })
  }

  /** Pushes one update, as batch `batch`, into `region`. */
  push(region: string, batch: number, update: Uint8Array<ArrayBuffer>): void {
    this.send({ type: 'push', region, batch, updates: [update] })
  }

  close(): void {
    this.#socket.close(1000, 'smoke done')
  }

  /** The next message of `inbox`, waiting for one; a problem or a close fails the wait for `type`. */
  async #shift<M>(inbox: M[], type: string): Promise<M> {
    for (;;) {
      const message = inbox.shift()

      if (message) {
        return message
      }

      if (this.#problem) {
        throw new Error(this.#problem)
      }

      if (this.#closedWith) {
        throw new Error(`expected ${type}, the socket closed with ${this.#closedWith.code}`)
      }

      await new Promise<void>((resolve) => this.#wakers.push(resolve))
    }
  }

  /** Keeps a row message, a part only once it completed its message. */
  #takeRow(message: RowServerMessage): void {
    if (message.type !== 'row-part') {
      this.#rowInbox.push(message)

      return
    }

    const whole = this.#assembly.take(message, message)

    if (whole !== undefined) {
      decodeRowMessage(rowServerMessage, new TextDecoder().decode(whole)).match(
        (inner) => this.#takeRow(inner),
        (error) => {
          this.#problem = `a row message's parts do not decode: ${error.message}`
        },
      )
    }
  }

  #wake(): void {
    for (const wake of this.#wakers.splice(0)) {
      wake()
    }
  }
}
