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

import { okAsync, ResultAsync } from 'neverthrow'

import type { DataError } from '@workspace/data'
import { defineAbilityFor, type Member } from '@workspace/kernel'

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
import { type ReplicaSchema, rowTablesOf } from '../../schema'

import { type CommandHub, single, takeCommand } from './command-step'
import { effectiveRead } from './effective-read'
import { formOf, toUpsert } from './forms'
import { Outbound, type RowSubscriber } from './outbound'
import type { RowAuthority, TenantMember, TenantTurn } from './row-authority.port'
import type { RowStore, StoredRow } from './row-store.port'
import { enqueueRows, heldKey, type Subscription, Subscriptions } from './subscriptions'
import { completed, type Envelope, frameUnits, wholeUnit } from './units'
import { type HeldRow, visibleDiff } from './visible-diff'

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

type Visible = ReadonlyMap<string, { readonly row: StoredRow; readonly held: HeldRow }>

export class RowHub {
  readonly #options: RowHubOptions
  readonly #frameBytes: number
  readonly #subscriptions = new Subscriptions()

  readonly #commandHub: CommandHub

  constructor(options: RowHubOptions) {
    this.#options = options
    this.#frameBytes = options.frameBytes ?? ROW_FRAME_BYTES
    this.#commandHub = {
      store: options.store,
      schema: options.schema,
      subscriptions: this.#subscriptions,
      frameBytes: this.#frameBytes,
      refuse: (subscriber, message, reason) => this.#refuse(subscriber, message, reason),
    }
  }

  /**
   * Answers `message`, the subscribe of `subscriber` to a tenant region, in the tenant's turn. It
   * replaces the connection's earlier subscription to the region. A member whose membership the
   * directory does not hold, or holds under another generation, is refused `forbidden`; a failed
   * read of the directory or of the rows is reported and sends nothing.
   */
  subscribe(subscriber: RowSubscriber, message: RowsSubscribe): void {
    this.#subscriptions.drop(subscriber.id, message.region)
    this.#inTurn(subscriber, message, (turn, ref) => this.#answer(turn, ref, subscriber, message))
  }

  /**
   * Judges `message`, a command of `subscriber`, in the tenant's turn, and answers it: a write's
   * post-state goes to every subscription of the region that reads the row, the sender's first,
   * then the sender's ack; a command that changes nothing is acked again; a refused one is answered
   * `row-refused`. A command off the connection's current complete subscription is refused
   * `not-subscribed`; a failed read or write of the database is reported and answers nothing.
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

  /** The connection is gone: its subscriptions stop and go. */
  forget(subscriber: string): void {
    this.#subscriptions.forget(subscriber)
  }

  /** Stops every subscription. */
  close(): void {
    for (const connection of this.#subscriptions.connections()) {
      this.forget(connection)
    }
  }

  /** Runs `step` in the turn of the tenant `message`'s region names; a region naming none is refused. */
  #inTurn(
    subscriber: RowSubscriber,
    message: RowsSubscribe | RowCommand,
    step: (turn: TenantTurn, ref: RegionRef) => ResultAsync<void, DataError>,
  ): void {
    const ref = regionRefOf(message.region)
    const key = ref === undefined ? undefined : tenantKeyOf(ref)

    if (ref === undefined || key === undefined) {
      this.#refuse(subscriber, message, 'forbidden')

      return
    }

    void this.#options.authority
      .inTurn(key, (turn) => step(turn, ref))
      .match(
        () => {},
        (error) => this.#options.onError(error),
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

      return this.#visible(ref, member).map((visible) => this.#start(subscriber, message, visible))
    })
  }

  /** Every row of the region's row tables `member` reads, each with the form it receives, by key. */
  #visible(ref: RegionRef, member: TenantMember): ResultAsync<Visible, DataError> {
    const { schema, store } = this.#options
    const tables = rowTablesOf(schema, 'tenant')
    const actor: Member = { id: member.identity, role: member.role }
    const ability = defineAbilityFor(actor, schema)

    return ResultAsync.combine(tables.map((table) => store.rows(ref, table))).map((byTable) => {
      const visible = new Map<string, { readonly row: StoredRow; readonly held: HeldRow }>()

      for (const row of byTable.flat()) {
        if (effectiveRead(actor, schema[row.table], row.values, false)) {
          visible.set(heldKey(row.table, row.id), {
            row,
            held: { version: row.version, form: formOf(ability, row.table, row.values) },
          })
        }
      }

      return visible
    })
  }

  /**
   * Starts the subscription: the rows the device holds unchanged are held at once; the form
   * changes go first as one unit, then the removals and the other rows in units of one frame, the
   * last frame marked complete, which completes the subscription once it was handed over.
   */
  #start(subscriber: RowSubscriber, message: RowsSubscribe, visible: Visible): void {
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
      identity: subscriber.identity,
      envelope,
      held: new Map(diff.unchanged.flatMap((key) => heldOf(views, key))),
      projected: new Map(views),
      outbound: new Outbound(subscriber, this.#options.clock, this.#frameBytes),
      complete: false,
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
