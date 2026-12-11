import { match } from 'ts-pattern'

import type { DataError } from '@workspace/data'
import {
  CLOSE,
  clientMessage,
  decodeMessage,
  encodeMessage,
  type MembershipList,
  type ServerMessage,
  serverMessage,
  type TenantRole,
} from '@workspace/replica/protocol'
import { decodeRowMessage, type RowClientMessage, rowClientMessage } from '@workspace/replica/rows'

import type { ConnectionState } from './connected-device'
import type { SocketLike, SyncConnectionDeps } from './deps'
import { DeviceSeen } from './device-seen'
import { ConnectionHello } from './hello'
import type { ConnectionHost } from './host'
import { answerFailed, type EndCode, REASON, SERVER_ERROR, SUPERSEDED } from './reasons'
import { RegionChanges } from './region-changes'
import { RegionSubscriptions } from './region-subscriptions'
import { DeviceRequests } from './requests'
import { DeviceRows } from './rows'

/** The reason a socket closed by the registry with `code` is given: every code says its own. */
function endReason(code: EndCode): string {
  return match(code)
    .with(CLOSE.signedOut, () => REASON.signedOut)
    .with(CLOSE.revoked, () => REASON.revoked)
    .with(CLOSE.passwordChanged, () => REASON.passwordChanged)
    .with(CLOSE.deviceLimit, () => REASON.deviceLimit)
    .with(CLOSE.banned, () => REASON.banned)
    .with(SUPERSEDED, () => REASON.superseded)
    .exhaustive()
}

/**
 * One device's WebSocket to the gateway. The device says hello with its session token first,
 * within the hello time; once its session is read it is welcomed with its identity's private
 * region, the region of each organisation the identity belongs to (one whose database cannot be
 * read is left out until the next hello), those memberships and the account's platform roles,
 * and may subscribe, pull, push, probe and compact in those regions only, each handed to the region
 * hub, which answers the device itself and checks its batches against the identity. Messages
 * are handled one at a time, in the order they came. A change of the identity's memberships
 * does not wait for them: the device leaves the regions it may no longer name at once, so a
 * message handled from then on that names one is refused and the hub sends it nothing more
 * there (what is under way finishes), may name the new ones, and is sent the memberships; a
 * revocation takes one region away the same way without a message. A change told while the
 * hello is under way applies right after the welcome. Text the protocol refuses closes the
 * socket, a hello that names no device among it; so do a region the device may not name and a
 * sign-out (`requests.ts`). A device signed out from another one is closed at once with
 * 4001, whatever it is doing. How a hello's session is read and checked against its device, and
 * how a device holds one live socket: `hello.ts`. A welcomed device's row messages are read
 * before any other and go to the row hub, never through the regions it may name: the hub judges
 * them in the organisation's turn (`rows.ts`).
 */
export class SyncConnection {
  readonly #socket: SocketLike
  readonly #onError: (error: DataError) => void
  readonly #subscriptions: RegionSubscriptions
  readonly #seen: DeviceSeen
  readonly #changes: RegionChanges
  readonly #requests: DeviceRequests
  readonly #rows: DeviceRows
  readonly #hello: ConnectionHello
  #state: ConnectionState
  /** Settles once every message so far has been handled. */
  #queue: Promise<void> = Promise.resolve()
  /** Takes the connection out of the registry; nothing to take until the session is read. */
  #unregister: () => void = () => {}

  constructor(socket: SocketLike, deps: SyncConnectionDeps) {
    this.#socket = socket
    this.#onError = deps.onError ?? ((error) => deps.log.error({ code: error.code }, error.message))
    this.#subscriptions = new RegionSubscriptions(deps.hub, {
      id: crypto.randomUUID(),
      send: (message) => this.#send(message),
    })
    this.#seen = new DeviceSeen(deps)

    const host: ConnectionHost = {
      device: () => (this.#state.kind === 'ready' ? this.#state.device : undefined),
      ready: (device) => {
        this.#state = { kind: 'ready', device }
      },
      isClosed: () => this.#isClosed(),
      send: (message) => this.#send(message),
      close: (code, reason) => this.#close(code, reason),
      fail: (error) => this.#fail(error),
    }

    this.#changes = new RegionChanges({
      host,
      subscriptions: this.#subscriptions,
      schema: deps.schema,
      helloUnderWay: () => this.#state.kind === 'waiting',
    })
    this.#requests = new DeviceRequests(deps, { host, subscriptions: this.#subscriptions })
    this.#rows = new DeviceRows(deps.rows, {
      identity: () => (this.#state.kind === 'ready' ? this.#state.device.identity.id : ''),
      send: (text) => this.#socket.send(text),
      close: (reason) => this.#close(SERVER_ERROR, reason),
    })
    this.#hello = new ConnectionHello(deps, {
      host,
      listener: this,
      registered: (unregister) => {
        this.#unregister = unregister
      },
      seen: this.#seen,
      changes: this.#changes,
    })
    this.#state = {
      kind: 'waiting',
      // A late hello is no sign of a bad session: the device connects again and says it in time.
      cancelHello: deps.clock.schedule(deps.helloTimeoutMs ?? 10_000, () =>
        this.#close(CLOSE.timeout, REASON.silent),
      ),
    }
  }

  /** Handles one text message once the ones before it are handled; never rejects. */
  receive(text: string): Promise<void> {
    return this.#enqueue(() => this.#dispatch(text))
  }

  /**
   * The identity's memberships changed: at once, whatever message is being handled, the device
   * leaves the regions it may no longer name, may name the new ones, and is sent the
   * memberships. Resolves once they were sent, or the socket closed: right after the welcome
   * while the hello is under way. Never rejects.
   */
  memberships(next: MembershipList): Promise<void> {
    return this.#changes.memberships(next)
  }

  /**
   * The identity left the organisation of `region`: at once, whatever message is being
   * handled, the device may no longer name it and leaves it. Nothing is sent: the memberships
   * follow. Resolves once that holds; while the hello is under way it applies right after the
   * welcome, before any later message is handled. Never rejects.
   */
  revoke(region: string): Promise<void> {
    return this.#changes.revoke(region)
  }

  /**
   * The identity's role in the organisation of `region` is now `role`: at once, whatever message
   * is being handled, the device's pushes there are judged by it, those already queued included,
   * and so are the ones of a subscription it makes later. Nothing is sent: the memberships
   * follow. Resolves once that holds; while the hello is under way it applies right after the
   * welcome, in the order of the changes told. Never rejects.
   */
  rerole(region: string, role: TenantRole): Promise<void> {
    return this.#changes.rerole(region, role)
  }

  /**
   * The device was signed out, from another device or over a socket of its own, or a new
   * sign-in of the device took its session over (`SUPERSEDED`): the socket closes with `code` at
   * once, whatever message is being handled and also while the hello is under way, before its
   * welcome. Resolves once it closed. Never rejects.
   */
  end(code: EndCode): Promise<void> {
    this.#close(code, endReason(code))

    return Promise.resolve()
  }

  /**
   * A newer hello of the device took over: the socket closes at once, without signing the device
   * out, and is served no more.
   */
  supersede(): void {
    this.#close(SUPERSEDED, REASON.superseded)
  }

  /** The socket sent what it had queued: the row hub's next frame may go. */
  drained(): void {
    this.#rows.drain()
  }

  /** The socket closed: leaves every region and its rows, unregisters and ignores whatever comes later. */
  closed(): void {
    if (this.#state.kind === 'waiting') {
      this.#state.cancelHello()
    }

    this.#state = { kind: 'closed' }
    this.#unregister()
    this.#changes.closed()
    this.#subscriptions.leaveAll()
    this.#rows.closed()
  }

  /** Runs `work` once the work before it is done; never rejects. */
  #enqueue(work: () => Promise<void>): Promise<void> {
    const handled = this.#queue.then(() => this.#handle(work))

    this.#queue = handled

    return handled
  }

  async #handle(work: () => Promise<void>): Promise<void> {
    if (this.#state.kind === 'closed') {
      return
    }

    try {
      await work()
    } catch (cause) {
      this.#fail(answerFailed(cause))
    }
  }

  async #dispatch(text: string): Promise<void> {
    const row = decodeRowMessage(rowClientMessage, text)

    if (row.isOk()) {
      this.#dispatchRow(row.value)

      return
    }

    const decoded = decodeMessage(clientMessage, text)

    if (decoded.isErr()) {
      this.#close(CLOSE.protocol, REASON.malformed)

      return
    }

    const message = decoded.value
    const state = this.#state

    if (state.kind === 'waiting') {
      if (message.type !== 'hello') {
        this.#close(CLOSE.protocol, REASON.helloFirst)

        return
      }

      state.cancelHello()
      await this.#hello.say(message)

      return
    }

    if (state.kind === 'ready') {
      this.#seen.talked(state.device)
      await this.#requests.serve(state.device, message)
    }
  }

  /** A row message: once the device is welcomed, the row hub's; before, a broken protocol. */
  #dispatchRow(message: RowClientMessage): void {
    const state = this.#state

    if (state.kind === 'waiting') {
      this.#close(CLOSE.protocol, REASON.helloFirst)

      return
    }

    if (state.kind === 'ready') {
      this.#seen.talked(state.device)

      if (!this.#rows.serve(message)) {
        this.#close(CLOSE.protocol, REASON.malformed)
      }
    }
  }

  /** Reports a failure the connection did not expect, answers it and closes as a failed server. */
  #fail(error: DataError): void {
    this.#onError(error)

    try {
      this.#send({ type: 'error', code: 'internal', message: REASON.failed })
    } catch {
      // The socket that could not take the answer is closed below; the failure is reported.
    }

    this.#close(SERVER_ERROR, REASON.failed)
  }

  /** Whether the socket took the message: one it dropped is lost. */
  #send(message: ServerMessage): boolean {
    return this.#socket.send(encodeMessage(serverMessage, message)) !== 0
  }

  #close(code: number, reason: string): void {
    if (this.#isClosed()) {
      return
    }

    this.closed()
    this.#socket.close(code, reason)
  }

  #isClosed(): boolean {
    return this.#state.kind === 'closed'
  }
}
