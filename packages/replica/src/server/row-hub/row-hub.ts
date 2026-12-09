/**
 * The server's hub of the row path: for each connection and each tenant region it delivers the
 * rows of the tables delivered by rows that its member reads, each in the form the member's
 * ability gives it, and keeps what it advertised (the held set) and what it queued on top (the
 * projected set). A subscribe is answered in the tenant's turn, against the device's whole
 * inventory: the rows it lacks, holds at another version or in another form, and the removal of
 * the rows it may no longer hold. A command is judged in the tenant's turn too, and a write it
 * makes is queued to every subscription of the region, the sender's own before its ack. The turn
 * only computes and queues; each subscription's sender sends after it.
 */

import { okAsync, type ResultAsync } from 'neverthrow'

import type { DataError } from '@workspace/data'

import type { Clock } from '../../clock'
import { sameGeneration } from '../../protocol'
import type { RegionRef } from '../../region-doc'
import { regionRefOf, tenantKeyOf } from '../../region-ref'
import {
  ROW_FRAME_BYTES,
  type RowCommand,
  type RowRefusalReason,
  type RowServerMessage,
  type RowsSubscribe,
} from '../../rows'
import type { ReplicaSchema } from '../../schema'

import { type CommandHub, single, takeCommand } from './command-step'
import { toUpsert } from './forms'
import { fenceMember, type MembershipHub, reconcileMember, retireTenant } from './membership-steps'
import { Outbound, type RowSubscriber } from './outbound'
import type { RowAuthority, TenantTurn } from './row-authority.port'
import type { RowStore } from './row-store.port'
import { enqueueRows, heldKey, type Subscription, Subscriptions } from './subscriptions'
import { completed, type Envelope, frameUnits, wholeUnit } from './units'
import { type HeldRow, visibleDiff } from './visible-diff'
import { type VisibleRows, visibleRows } from './visible-rows'

export type { RowSubscriber } from './outbound'
export { heldKey } from './subscriptions'

export interface RowHubOptions {
  readonly store: RowStore
  readonly authority: RowAuthority
  readonly schema: ReplicaSchema
  readonly clock: Clock
  readonly onError: (error: DataError) => void
  /** The most bytes of one frame; `ROW_FRAME_BYTES` unless a spec needs small frames. */
  readonly frameBytes?: number
}

export class RowHub {
  readonly #options: RowHubOptions
  readonly #frameBytes: number
  readonly #subscriptions = new Subscriptions()
  /**
   * The subscribes of each connection still waiting for their turn: a connection that goes while
   * one waits (`forget`) leaves this map, and the answer then registers nothing for it.
   */
  readonly #waiting = new Map<string, Set<RowsSubscribe>>()

  readonly #commandHub: CommandHub
  readonly #membershipHub: MembershipHub

  constructor(options: RowHubOptions) {
    this.#options = options
    this.#frameBytes = options.frameBytes ?? ROW_FRAME_BYTES
    this.#commandHub = {
      store: options.store,
      schema: options.schema,
      subscriptions: this.#subscriptions,
      clock: options.clock,
      frameBytes: this.#frameBytes,
      refuse: (subscriber, message, reason) => this.#refuse(subscriber, message, reason),
    }
    this.#membershipHub = {
      store: options.store,
      schema: options.schema,
      subscriptions: this.#subscriptions,
      clock: options.clock,
      frameBytes: this.#frameBytes,
    }
  }

  /**
   * Answers `message`, the subscribe of `subscriber` to a tenant region, in the tenant's turn. It
   * replaces the connection's earlier subscription to the region. A member whose membership the
   * directory does not hold, or holds under another generation, is refused `forbidden`; a failed
   * read of the directory or of the rows is reported and closes the connection (`#inTurn`).
   */
  subscribe(subscriber: RowSubscriber, message: RowsSubscribe): void {
    const waiting = this.#waiting.get(subscriber.id) ?? new Set<RowsSubscribe>()

    waiting.add(message)
    this.#waiting.set(subscriber.id, waiting)
    this.#subscriptions.drop(subscriber.id, message.region)
    this.#inTurn(
      subscriber,
      message,
      (turn, ref) => this.#answer(turn, ref, subscriber, message),
      () => this.#settled(subscriber.id, message),
    )
  }

  /**
   * Judges `message`, a command of `subscriber`, in the tenant's turn, and answers it: a write's
   * post-state goes to every subscription of the region that reads the row, the sender's first,
   * then the sender's ack; a command that changes nothing is acked again; a refused one is answered
   * `row-refused`. A command off the connection's current complete subscription is refused
   * `not-subscribed`; a failed read or write of the database is reported, answers nothing and
   * closes the connection (`#inTurn`).
   */
  command(subscriber: RowSubscriber, message: RowCommand): void {
    this.#inTurn(subscriber, message, (turn, ref) =>
      takeCommand(this.#commandHub, turn, ref, subscriber, message),
    )
  }

  /** What the hub advertised to the subscription of connection `subscriber` to `region`. */
  held(subscriber: string, region: string): ReadonlyMap<string, HeldRow> {
    return this.#subscriptions.get(subscriber, region)?.held ?? new Map()
  }

  /** What the hub advertised and queued to the subscription of connection `subscriber` to `region`. */
  projected(subscriber: string, region: string): ReadonlyMap<string, HeldRow> {
    return this.#subscriptions.get(subscriber, region)?.projected ?? new Map()
  }

  /**
   * In the tenant's turn a membership path holds (it asks for none): fences the subscriptions of
   * `identity` to `region`, which send nothing more until `reconcileMember` ends them.
   */
  fenceMember(region: string, identity: string): void {
    fenceMember(this.#membershipHub, region, identity)
  }

  /**
   * In the tenant's turn a membership path holds, once the directory committed the change: ends
   * the fenced subscriptions of `identity` to `region` as its membership now stands, and brings
   * every other subscription of the region to what the directory committed. A read that failed
   * on the way is reported: each subscription it would have brought in step was asked to
   * subscribe again, so the change it follows stands.
   */
  reconcileMember(turn: TenantTurn, region: string, identity: string): Promise<void> {
    return reconcileMember(this.#membershipHub, turn, region, identity).match(
      () => undefined,
      (error) => this.#options.onError(error),
    )
  }

  /** The tenant of `region` is gone: every subscription to it stops and goes, without a frame. */
  retireTenant(region: string): void {
    retireTenant(this.#membershipHub, region)
  }

  /** The connection is gone: its subscriptions stop and go. */
  forget(subscriber: string): void {
    this.#waiting.delete(subscriber)
    this.#subscriptions.forget(subscriber)
  }

  /** The subscribe `message` of connection `subscriber` left its turn, answered or failed. */
  #settled(subscriber: string, message: RowsSubscribe): void {
    const waiting = this.#waiting.get(subscriber)

    waiting?.delete(message)

    if (waiting?.size === 0) {
      this.#waiting.delete(subscriber)
    }
  }

  /** Stops every subscription. */
  close(): void {
    for (const connection of this.#subscriptions.connections()) {
      this.forget(connection)
    }
  }

  /**
   * Runs `step` in the turn of the tenant `message`'s region names; a region naming none is
   * refused. A step that failed (a read or a write the database or the directory failed) is
   * reported and closes the connection: the row protocol has no answer for a failure of the
   * server's, so the device connects again, subscribes with its inventory and replays its outbox,
   * and the command is judged again.
   */
  #inTurn(
    subscriber: RowSubscriber,
    message: RowsSubscribe | RowCommand,
    step: (turn: TenantTurn, ref: RegionRef) => ResultAsync<void, DataError>,
    settled: () => void = () => {},
  ): void {
    const ref = regionRefOf(message.region)
    const key = ref === undefined ? undefined : tenantKeyOf(ref)

    if (ref === undefined || key === undefined) {
      this.#refuse(subscriber, message, 'forbidden')
      settled()

      return
    }

    void this.#options.authority
      .inTurn(key, (turn) => step(turn, ref))
      .match(
        () => settled(),
        (error) => {
          settled()
          this.#options.onError(error)
          subscriber.close('failed')
        },
      )
  }

  /** The answer to a subscribe, computed in the tenant's turn and queued for after it. */
  #answer(
    turn: TenantTurn,
    ref: RegionRef,
    subscriber: RowSubscriber,
    message: RowsSubscribe,
  ): ResultAsync<void, DataError> {
    return turn.member(subscriber.identity).andThen((member) => {
      if (member === undefined || !sameGeneration(member.generation, message.generation)) {
        this.#refuse(subscriber, message, 'forbidden')

        return okAsync(undefined)
      }

      return visibleRows(this.#options.store, this.#options.schema, ref, member).map((visible) =>
        this.#start(subscriber, message, visible),
      )
    })
  }

  /**
   * Starts the subscription: the rows the device holds unchanged are held at once; the form
   * changes go first as one unit, then the removals and the other rows in units of one frame, the
   * last frame marked complete, which completes the subscription once it was handed over.
   */
  #start(subscriber: RowSubscriber, message: RowsSubscribe, visible: VisibleRows): void {
    if (this.#waiting.get(subscriber.id)?.has(message) !== true) {
      // The connection went while its rows were read: nothing to register, nothing to send.
      return
    }

    const envelope: Envelope = {
      region: message.region,
      generation: message.generation,
      sub: message.sub,
    }
    const inventory = new Map(
      message.inventory.map(({ table, id, version, form }) => [
        heldKey(table, id),
        { version, form },
      ]),
    )
    const views = new Map([...visible].map(([key, { held }]) => [key, held]))
    const diff = visibleDiff(inventory, views)
    const upsertOf = (key: string) => {
      const found = visible.get(key)

      return found === undefined ? [] : [toUpsert(found.row, found.held)]
    }
    const removals = diff.removals.flatMap((key) => {
      const entry = message.inventory.find(({ table, id }) => heldKey(table, id) === key)

      return entry === undefined ? [] : [{ table: entry.table, id: entry.id }]
    })
    const changes = diff.formChanges.flatMap(upsertOf)
    const units = completed(envelope, [
      ...(changes.length > 0 ? [wholeUnit(envelope, changes, [], this.#frameBytes)] : []),
      ...frameUnits(envelope, diff.upserts.flatMap(upsertOf), removals, this.#frameBytes),
    ])
    const subscription: Subscription = {
      subscriber,
      identity: subscriber.identity,
      envelope,
      held: new Map(diff.unchanged.flatMap((key) => heldOf(views, key))),
      projected: new Map(views),
      outbound: new Outbound(subscriber, this.#options.clock, this.#frameBytes),
      complete: false,
      fenced: false,
    }

    this.#subscriptions.set(subscriber.id, subscription)
    units.forEach((unit, at) => {
      enqueueRows(subscription, unit, () => {
        subscription.complete ||= at === units.length - 1
      })
    })
  }

  /**
   * Refuses `message` with `reason`, its subscription id named, and its command's when it is one:
   * behind what the connection's subscription to the region has queued, or by itself with none.
   */
  #refuse(
    subscriber: RowSubscriber,
    message: RowsSubscribe | RowCommand,
    reason: RowRefusalReason,
  ): void {
    const frame: RowServerMessage = {
      type: 'row-refused',
      region: message.region,
      generation: message.generation,
      sub: message.sub,
      ...(message.type === 'row-command' ? { cid: message.cid } : {}),
      reason,
    }
    const current = this.#subscriptions.get(subscriber.id, message.region)

    if (current === undefined) {
      new Outbound(subscriber, this.#options.clock, this.#frameBytes).enqueue(
        single(frame),
        () => {},
      )
    } else {
      enqueueRows(current, single(frame))
    }
  }
}

const heldOf = (views: ReadonlyMap<string, HeldRow>, key: string): Array<[string, HeldRow]> => {
  const held = views.get(key)

  return held === undefined ? [] : [[key, held]]
}
