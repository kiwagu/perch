/**
 * A device's end of the served gateway's sync socket, for the specs of what the socket carries:
 * it says hello, keeps every message the gateway sent it, of the regions or of the rows, in the
 * order they came (the parts of a row message put back together), and waits for the ones a spec
 * names.
 */

import {
  type ClientMessage,
  clientMessage,
  decodeMessage,
  encodeMessage,
  PROTOCOL_VERSION,
  type ServerMessage,
  serverMessage,
} from '@workspace/replica/protocol'
import {
  decodeRowMessage,
  encodeRowMessage,
  PartAssembly,
  type RowClientMessage,
  type RowServerMessage,
  rowClientMessage,
  rowServerMessage,
} from '@workspace/replica/rows'

type Welcome = Extract<ServerMessage, { readonly type: 'welcome' }>

/** The longest a spec waits for a message before it fails. */
const WAIT_MS = 8000

export interface Closed {
  readonly code: number
  readonly reason: string
}

export class SocketDevice {
  readonly #socket: WebSocket
  readonly #wakers = new Set<() => void>()
  readonly #assembly = new PartAssembly()
  /** What the gateway sent of the regions, in order. */
  readonly regions: ServerMessage[] = []
  /** What the gateway sent of the rows, in order, each message whole. */
  readonly rows: RowServerMessage[] = []
  /** Settles once the socket closed. */
  readonly closed: Promise<Closed>
  #closedWith: Closed | undefined

  private constructor(socket: WebSocket) {
    this.#socket = socket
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
        this.#take(data)
        this.#wake()
      }
    })
  }

  /** Connects to the gateway on `port` and says hello as `device` with `token`; answers its welcome. */
  static async open(
    port: number,
    { token, device }: { readonly token: string; readonly device: string },
  ): Promise<{ readonly device: SocketDevice; readonly welcome: Welcome }> {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/sync`)

    await new Promise<void>((resolve, reject) => {
      socket.addEventListener('open', () => resolve())
      socket.addEventListener('error', () => reject(new Error('the sync socket did not open')))
    })

    const opened = new SocketDevice(socket)

    opened.send({ type: 'hello', protocol: PROTOCOL_VERSION, token, device })

    const welcome = await opened.until(() =>
      opened.regions.find((message): message is Welcome => message.type === 'welcome'),
    )

    return { device: opened, welcome }
  }

  send(message: ClientMessage): void {
    this.#socket.send(encodeMessage(clientMessage, message))
  }

  sendRow(message: RowClientMessage): void {
    this.#socket.send(encodeRowMessage(rowClientMessage, message))
  }

  /** Waits until `found` answers something of what came, at each message; fails past the wait. */
  async until<T>(found: () => T | undefined): Promise<T> {
    const deadline = Date.now() + WAIT_MS

    for (;;) {
      const answer = found()

      if (answer !== undefined) {
        return answer
      }

      const left = deadline - Date.now()

      if (left <= 0 || this.#closedWith !== undefined) {
        throw new Error(
          this.#closedWith === undefined
            ? `nothing awaited came within ${WAIT_MS} ms`
            : `the socket closed with ${this.#closedWith.code} (${this.#closedWith.reason})`,
        )
      }

      await new Promise<void>((resolve) => {
        const timer = setTimeout(wake, left)

        function wake(): void {
          clearTimeout(timer)
          resolve()
        }

        this.#wakers.add(wake)
      })
    }
  }

  close(): void {
    this.#socket.close(1000, 'spec done')
  }

  #take(text: string): void {
    const row = decodeRowMessage(rowServerMessage, text)

    if (row.isErr()) {
      this.regions.push(decodeMessage(serverMessage, text)._unsafeUnwrap())

      return
    }

    const message = row.value

    if (message.type !== 'row-part') {
      this.rows.push(message)

      return
    }

    const whole = this.#assembly.take(message, message)

    if (whole !== undefined) {
      this.rows.push(
        decodeRowMessage(rowServerMessage, new TextDecoder().decode(whole))._unsafeUnwrap(),
      )
    }
  }

  #wake(): void {
    for (const wake of [...this.#wakers]) {
      this.#wakers.delete(wake)
      wake()
    }
  }
}
