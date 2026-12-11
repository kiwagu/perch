/**
 * A command of a device, taken in its tenant's turn: checked against the connection's current
 * complete subscription, not fenced, and the member's generation, its id against its creator before the row
 * is looked up, judged (`judgeCommand`), carried out, and answered. A write's post-state is
 * queued to every subscription of the region, the sender's own included, and the sender's ack
 * behind it; a command that changes nothing is acked again; a refused one gets `row-refused`.
 */

import { errAsync, okAsync, ResultAsync } from 'neverthrow'

import type { DataError } from '@workspace/data'
import { isBoundId } from '@workspace/ids'
import { defineAbilityFor, type Member } from '@workspace/kernel'

import type { Clock } from '../../clock'
import { sameGeneration } from '../../protocol'
import type { RegionRef } from '../../region-doc'
import type { RowCommand, RowRefusalReason, RowServerMessage } from '../../rows'
import type { ReplicaSchema, ReplicaTable } from '../../schema'

import { type Judgement, judgeCommand } from './command-judge'
import { effectiveRead } from './effective-read'
import { fanOut } from './fan-out'
import { Outbound, type RowSubscriber } from './outbound'
import type { TenantMember, TenantTurn } from './row-authority.port'
import type { RowStore, StoredRow } from './row-store.port'
import { enqueueRows, type Subscription, type Subscriptions } from './subscriptions'

/** What the command step uses of its hub. */
export interface CommandHub {
  readonly store: RowStore
  readonly schema: ReplicaSchema
  readonly subscriptions: Subscriptions
  readonly clock: Clock
  readonly frameBytes: number
  /** Answers `message` with `row-refused` for `reason`. */
  refuse(subscriber: RowSubscriber, message: RowCommand, reason: RowRefusalReason): void
}

/** A unit of one frame. */
export const single = (frame: RowServerMessage) => ({ id: crypto.randomUUID(), frames: [frame] })

/**
 * Ends `subscription`, already dropped, by asking its device to subscribe again: one `row-refused`
 * with no command and the reason `not-subscribed`, on a sender of its own; the device answers with
 * its inventory and gets what it lacks.
 */
export function askToSubscribeAgain(
  at: { readonly clock: Clock; readonly frameBytes: number },
  subscription: Subscription,
): void {
  new Outbound(subscription.subscriber, at.clock, at.frameBytes).enqueue(
    single({ type: 'row-refused', ...subscription.envelope, reason: 'not-subscribed' }),
    () => {},
  )
}

export function takeCommand(
  hub: CommandHub,
  turn: TenantTurn,
  ref: RegionRef,
  subscriber: RowSubscriber,
  message: RowCommand,
): ResultAsync<void, DataError> {
  const { schema } = hub
  const refuse = (reason: RowRefusalReason | undefined) => {
    if (reason !== undefined) {
      hub.refuse(subscriber, message, reason)
    }

    return okAsync(undefined)
  }

  return turn.member(subscriber.identity).andThen((member) => {
    const subscription = hub.subscriptions.get(subscriber.id, message.region)
    const rules = rowTableOf(schema, message.table)

    if (member === undefined || !sameGeneration(member.generation, message.generation)) {
      return refuse('forbidden')
    }

    if (
      subscription?.envelope.sub !== message.sub ||
      !subscription.complete ||
      subscription.fenced
    ) {
      return refuse('not-subscribed')
    }

    if (rules?.rows === undefined) {
      return refuse('invalid')
    }

    const actor: Member = { id: member.identity, role: member.role }

    return boundToCreator(message, rules.rows.idPrefix, actor.id).andThen((bound) =>
      !bound
        ? refuse('forbidden')
        : targetOf(hub.store, ref, message).andThen(({ stored, tombstoned }) => {
            const judged = judgeCommand({
              member: actor,
              ability: defineAbilityFor(actor, schema),
              schema,
              stored,
              tombstoned,
              readable: stored !== undefined && effectiveRead(actor, rules, stored.values, false),
              command: message,
            })

            return judged.isErr()
              ? refuse(judged.error)
              : carryOut(hub, turn, ref, subscription, message, judged.value).andThen(refuse)
          }),
    )
  })
}

/** The row a command names as stored, and whether it was deleted. */
function targetOf(
  store: RowStore,
  ref: RegionRef,
  message: RowCommand,
): ResultAsync<{ stored: StoredRow | undefined; tombstoned: boolean }, DataError> {
  return store
    .row(ref, message.table, message.id)
    .andThen((stored) =>
      stored !== undefined
        ? okAsync({ stored, tombstoned: false })
        : store
            .tombstoned(ref, message.table, message.id)
            .map((tombstoned) => ({ stored: undefined, tombstoned })),
    )
}

/**
 * Carries out a judged command: writes or deletes the row, queues the change to every
 * subscription of the region, then the sender's ack. Answers the refusal a write the store
 * refused stands for: `forbidden` for a peer another identity writes as, `invalid` for a row the
 * table refuses; none when it was carried out.
 */
function carryOut(
  hub: CommandHub,
  turn: TenantTurn,
  ref: RegionRef,
  sender: Subscription,
  message: RowCommand,
  judgement: Judgement,
): ResultAsync<RowRefusalReason | undefined, DataError> {
  const { store } = hub
  const ack = (outcome: 'written' | 'deleted') => {
    enqueueRows(sender, single({ type: 'row-ack', ...sender.envelope, cid: message.cid, outcome }))
  }
  // The roster is read before the write: once the write committed, nothing is left to fail
  // between it and the fan-out, so no device is left behind a committed change it never received.
  const changed = (members: readonly TenantMember[], row: StoredRow | undefined) => {
    fanOut({
      subscriptions: hub.subscriptions.ofRegion(message.region),
      members: new Map(members.map((member) => [member.identity, member])),
      schema: hub.schema,
      table: message.table,
      id: message.id,
      row,
      frameBytes: hub.frameBytes,
    })
    ack(row === undefined ? 'deleted' : 'written')

    return undefined
  }

  // A write or a removal that failed may have committed all the same (its answer lost on the way
  // back): every other device of the region subscribes again, so its inventory meets the row as
  // it is; the sender's connection closes and does the same.
  const unknown = (error: DataError) => {
    for (const subscription of hub.subscriptions.ofRegion(message.region)) {
      if (subscription !== sender) {
        hub.subscriptions.drop(subscription.subscriber.id, message.region)
        askToSubscribeAgain(hub, subscription)
      }
    }

    return errAsync(error)
  }

  switch (judgement.kind) {
    case 'no-change':
      ack('written')

      return okAsync(undefined)
    case 'remove':
      return turn.members().andThen((members) =>
        store
          .remove(ref, message.table, message.id)
          .orElse(unknown)
          .map(() => changed(members, undefined)),
      )
    case 'write':
      return turn.members().andThen((members) =>
        store
          .write(ref, judgement.write)
          .map((row): StoredRow | RowRefusalReason => row)
          .orElse((error) =>
            error.code === 'data:WRITE_REJECTED'
              ? okAsync<StoredRow | RowRefusalReason, DataError>(
                  error.message.startsWith('peer') ? 'forbidden' : 'invalid',
                )
              : unknown(error),
          )
          .map((written) => (typeof written === 'string' ? written : changed(members, written))),
      )
  }
}

/** The rules of `table` when it is a table of the tenant region delivered by rows. */
function rowTableOf(schema: ReplicaSchema, table: string): ReplicaTable | undefined {
  const rules = Object.hasOwn(schema, table) ? schema[table] : undefined

  return rules?.region === 'tenant' && rules.read !== undefined && rules.rows !== undefined
    ? rules
    : undefined
}

/**
 * Whether a create's id is bound to its creator `actor` by the seed it carries; a create with no
 * seed is not. Any other command names a row that exists, so its id is not checked here.
 */
function boundToCreator(
  message: RowCommand,
  prefix: string,
  actor: string,
): ResultAsync<boolean, DataError> {
  if (message.op !== 'create') {
    return okAsync(true)
  }

  return message.seed === undefined
    ? okAsync(false)
    : ResultAsync.fromSafePromise(isBoundId(message.id, prefix, actor, message.seed))
}
