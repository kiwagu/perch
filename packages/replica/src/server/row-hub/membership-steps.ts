/**
 * What a membership change does to the row path, inside the tenant's turn the membership path
 * already holds: these steps never ask for a turn, so a path that calls them in its own turn
 * never waits for itself. First the fence: the member's subscriptions to the tenant send nothing
 * more, their unsent frames (acks included) are dropped, and what they queued is forgotten. Then,
 * once the directory committed the change, the reconcile: a member whose membership ended loses
 * its subscriptions without a frame (the membership list removes the tenant's database on its
 * devices); a member that stays, or one whose membership could not be read, is told its
 * subscription ended, `row-refused` with no command and the reason `not-subscribed`, and
 * subscribes again, so its rows are recomputed for the role it holds then. Every other
 * subscription of the tenant gets the difference the directory's committed state makes for it,
 * as one unit; one whose difference could not be read is asked to subscribe again, so its
 * inventory meets that state.
 */

import { errAsync, okAsync, ResultAsync } from 'neverthrow'

import { type DataError, dataError } from '@workspace/data'

import type { Clock } from '../../clock'
import type { RegionRef } from '../../region-doc'
import { regionRefOf } from '../../region-ref'
import type { ReplicaSchema } from '../../schema'

import { askToSubscribeAgain } from './command-step'
import { toUpsert } from './forms'
import type { TenantMember, TenantTurn } from './row-authority.port'
import type { RowStore } from './row-store.port'
import { enqueueRows, rowOfKey, type Subscription, type Subscriptions } from './subscriptions'
import { wholeUnit } from './units'
import { visibleDiff } from './visible-diff'
import { visibleRows } from './visible-rows'

/** What the membership steps use of their hub. */
export interface MembershipHub {
  readonly store: RowStore
  readonly schema: ReplicaSchema
  readonly subscriptions: Subscriptions
  readonly clock: Clock
  readonly frameBytes: number
}

const ofMember = (hub: MembershipHub, region: string, identity: string) =>
  hub.subscriptions.ofRegion(region).filter((subscription) => subscription.identity === identity)

/** Fences `identity`'s subscriptions to `region`: no frame more, nothing queued kept. */
export function fenceMember(hub: MembershipHub, region: string, identity: string): void {
  for (const subscription of ofMember(hub, region, identity)) {
    subscription.fenced = true
    subscription.outbound.stop()
    subscription.projected.clear()

    for (const [key, held] of subscription.held) {
      subscription.projected.set(key, held)
    }
  }
}

/**
 * Ends `identity`'s fenced subscriptions to `region` as the directory now holds its membership,
 * and brings every other subscription of the region to what its member may hold now.
 */
export function reconcileMember(
  hub: MembershipHub,
  turn: TenantTurn,
  region: string,
  identity: string,
): ResultAsync<void, DataError> {
  const ref = regionRefOf(region)
  // The member's fenced subscriptions end whatever the read answers; asked to subscribe again,
  // a device is judged afresh, so one whose membership ended is refused then.
  const endFenced = (askAgain: boolean) => {
    for (const subscription of ofMember(hub, region, identity)) {
      if (askAgain) {
        askToSubscribeAgain(hub, subscription)
      }

      hub.subscriptions.drop(subscription.subscriber.id, region)
    }
  }

  return turn
    .member(identity)
    .orElse((error) => {
      endFenced(true)

      return errAsync(error)
    })
    .andThen((member) => {
      endFenced(member !== undefined)

      const others = hub.subscriptions
        .ofRegion(region)
        .filter((subscription) => !subscription.fenced && subscription.identity !== identity)
      const askAgain = (subscription: Subscription) => {
        hub.subscriptions.drop(subscription.subscriber.id, region)
        askToSubscribeAgain(hub, subscription)
      }

      return ref === undefined || others.length === 0
        ? okAsync(undefined)
        : turn
            .members()
            .orElse((error) => {
              for (const subscription of others) {
                askAgain(subscription)
              }

              return errAsync(error)
            })
            .andThen((members) =>
              ResultAsync.combineWithAllErrors(
                others.map((subscription) =>
                  catchUp(hub, ref, members, subscription).orElse((error) => {
                    askAgain(subscription)

                    return errAsync(error)
                  }),
                ),
              ).mapErr(([first]) => first ?? dataError('data:QUERY_FAILED', 'a catch-up failed')),
            )
            .map(() => undefined)
    })
}

/** Queues `subscription` the difference between what it projects and what its member may hold. */
function catchUp(
  hub: MembershipHub,
  ref: RegionRef,
  members: readonly TenantMember[],
  subscription: Subscription,
): ResultAsync<void, DataError> {
  const member = members.find(({ identity }) => identity === subscription.identity)

  return visibleRows(hub.store, hub.schema, ref, member).map((visible) => {
    const views = new Map([...visible].map(([key, { held }]) => [key, held]))
    const diff = visibleDiff(subscription.projected, views)
    const upserts = [...diff.formChanges, ...diff.upserts].flatMap((key) => {
      const found = visible.get(key)

      return found === undefined ? [] : [toUpsert(found.row, found.held)]
    })
    const removals = diff.removals.map(rowOfKey)

    if (upserts.length > 0 || removals.length > 0) {
      enqueueRows(subscription, wholeUnit(subscription.envelope, upserts, removals, hub.frameBytes))
      subscription.projected.clear()

      for (const [key, held] of views) {
        subscription.projected.set(key, held)
      }
    }

    return undefined
  })
}

/** The tenant of `region` is gone: every subscription to it stops and goes, without a frame. */
export function retireTenant(hub: MembershipHub, region: string): void {
  for (const subscription of hub.subscriptions.ofRegion(region)) {
    hub.subscriptions.drop(subscription.subscriber.id, region)
  }
}
