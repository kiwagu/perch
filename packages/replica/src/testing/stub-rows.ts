/**
 * The stub's row path: a real row hub over the stub's database, judged by the memberships the
 * test gave each identity (`setMemberships`), in turns taken one at a time per organisation.
 * Every row message crosses an encode and a decode, as on the socket, and a message larger than a
 * frame is put back together from its parts first. A test can lose the next ack, restart the hub,
 * and run a membership change in the organisation's turn as the gateway's membership paths do.
 */

import { okAsync, type Result, ResultAsync } from 'neverthrow'

import { type DataError, type LocalDb, tenantRegionId } from '@workspace/data'

import type { Clock } from '../clock'
import type { ProtocolError } from '../protocol'
import {
  decodeRowMessage,
  encodeRowMessage,
  PartAssembly,
  type RowClientMessage,
  type RowServerMessage,
  rowClientMessage,
  rowServerMessage,
} from '../rows'
import type { ReplicaSchema } from '../schema'
import {
  type RowAuthority,
  RowHub,
  type RowSubscriber,
  SurrealRowStore,
  singleDatabase,
  type TenantMember,
} from '../server'

export interface StubRowsOptions {
  readonly local: LocalDb
  readonly schema: ReplicaSchema
  readonly clock: Clock
  readonly failures: DataError[]
  readonly frameBytes?: number
  /** The members of the organisation `key`, as the test's memberships hold them now. */
  readonly members: (key: string) => readonly TenantMember[]
}

/** A message the protocol refuses here was built wrong by the row sync or the hub. */
function checked<T>(decoded: Result<T, ProtocolError>, type: string): T {
  if (decoded.isErr()) {
    throw new Error(`the protocol refuses a ${type} message: ${decoded.error.message}`)
  }

  return decoded.value
}

/** A device's row message as the gateway reads it: encoded, then decoded. */
const toGateway = (message: RowClientMessage): RowClientMessage =>
  checked(
    decodeRowMessage(rowClientMessage, encodeRowMessage(rowClientMessage, message)),
    message.type,
  )

/** The gateway's row message as the device reads it: encoded, then decoded. */
const toDevice = (message: RowServerMessage): RowServerMessage =>
  checked(
    decodeRowMessage(rowServerMessage, encodeRowMessage(rowServerMessage, message)),
    message.type,
  )

export class StubRows {
  readonly #options: StubRowsOptions
  readonly #turns = new Map<string, Promise<unknown>>()
  readonly #assemblies = new Map<string, PartAssembly>()
  readonly #authority: RowAuthority
  #hub: RowHub
  #dropAck = false
  #parts = 0

  constructor(options: StubRowsOptions) {
    this.#options = options
    this.#authority = {
      inTurn: (key, step) => {
        const turn = {
          tenantId: `tnt_${key}`,
          member: (identity: string) =>
            okAsync(options.members(key).find((member) => member.identity === identity)),
          members: () => okAsync(options.members(key)),
          pendingPurges: () => okAsync([]),
        }
        const run = (this.#turns.get(key) ?? Promise.resolve()).then(() => step(turn))

        this.#turns.set(
          key,
          run.catch(() => undefined),
        )

        return new ResultAsync(run)
      },
    }
    this.#hub = this.#newHub()
  }

  /** The row side of a connection: what the hub sends reaches `deliver`; a close makes the device reconnect. */
  subscriber(
    id: string,
    identity: string,
    deliver: (message: RowServerMessage) => void,
    reconnect: () => void,
  ): RowSubscriber {
    return {
      id,
      identity,
      send: (message) => {
        if (message.type === 'row-part') {
          this.#parts += 1
        }

        if (message.type === 'row-ack' && this.#dropAck) {
          this.#dropAck = false

          return 'sent'
        }

        deliver(toDevice(message))

        return 'sent'
      },
      drained: () => Promise.resolve(),
      close: () => reconnect(),
    }
  }

  /** A message the device sent on `subscriber`'s connection. */
  receive(subscriber: RowSubscriber, sent: RowClientMessage): void {
    const message = toGateway(sent)

    switch (message.type) {
      case 'rows-subscribe':
        this.#hub.subscribe(subscriber, message)

        return
      case 'row-command':
        this.#hub.command(subscriber, message)

        return
      case 'row-part': {
        this.#parts += 1

        const assembly = this.#assemblies.get(subscriber.id) ?? new PartAssembly()

        this.#assemblies.set(subscriber.id, assembly)

        const whole = assembly.take(message, { generation: message.generation, sub: message.sub })

        if (whole !== undefined) {
          this.receive(
            subscriber,
            decodeRowMessage(rowClientMessage, new TextDecoder().decode(whole))._unsafeUnwrap(),
          )
        }
      }
    }
  }

  /** The connection is gone. */
  forget(id: string): void {
    this.#hub.forget(id)
    this.#assemblies.delete(id)
  }

  /** The next ack the hub sends is lost on its way. */
  dropNextAck(): void {
    this.#dropAck = true
  }

  /** How many row parts crossed, both ways. */
  parts(): number {
    return this.#parts
  }

  /** The hub restarts: every subscription it held is gone. */
  restart(): void {
    this.#hub.close()
    this.#hub = this.#newHub()
  }

  /**
   * Runs a membership change of `identity` in organisation `key`'s turn, as the gateway's
   * membership paths do: its subscriptions fenced, `change` made, then reconciled.
   */
  changeMembership(
    key: string,
    identity: string,
    change: () => void,
  ): ResultAsync<void, DataError> {
    const region = tenantRegionId(key)

    return this.#authority.inTurn(key, (turn) => {
      this.#hub.fenceMember(region, identity)
      change()

      return ResultAsync.fromSafePromise(this.#hub.reconcileMember(turn, region, identity))
    })
  }

  #newHub(): RowHub {
    const { local, schema, clock, failures, frameBytes } = this.#options

    return new RowHub({
      store: new SurrealRowStore({ databases: singleDatabase(local), schema }),
      authority: this.#authority,
      schema,
      clock,
      onError: (error) => failures.push(error),
      ...(frameBytes === undefined ? {} : { frameBytes }),
    })
  }
}
