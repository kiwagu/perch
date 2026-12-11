/**
 * The row hub's open subscriptions: for each connection, at most one subscription per tenant
 * region, each with what the hub advertised to it (the held set), what it queued on top (the
 * projected set) and its sender. Kept in memory only: a gateway restart loses them, and devices
 * subscribe again with their inventories.
 */

import type { Outbound, RowSubscriber } from './outbound'
import type { Envelope, Unit } from './units'
import type { HeldRow } from './visible-diff'

/** One connection's subscription to one tenant region. */
export interface Subscription {
  /** The connection. */
  readonly subscriber: RowSubscriber
  /** The identity the connection signed in as. */
  readonly identity: string
  readonly envelope: Envelope
  /** What the hub advertised: advanced when a unit's last frame was handed to the socket. */
  readonly held: Map<string, HeldRow>
  /** The held set with every queued unit applied. */
  readonly projected: Map<string, HeldRow>
  readonly outbound: Outbound
  /** Whether the answer to its subscribe was handed to the socket whole, its `complete` frame included. */
  complete: boolean
  /** Whether a membership change in the tenant's turn stopped it until it is reconciled. */
  fenced: boolean
}

/** The key of a row in a held set. */
export const heldKey = (table: string, id: string): string => `${table}:${id}`

/** The table and the id of the row a held set's key names. */
export function rowOfKey(key: string): { readonly table: string; readonly id: string } {
  const colon = key.indexOf(':')

  return { table: key.slice(0, colon), id: key.slice(colon + 1) }
}

/**
 * Queues `unit` on `subscription`: its held set takes the unit's rows once the unit's last frame
 * was handed to the socket, and `then` runs after that.
 */
export function enqueueRows(subscription: Subscription, unit: Unit, then = (): void => {}): void {
  subscription.outbound.enqueue(unit, () => {
    for (const frame of unit.frames) {
      if (frame.type === 'rows') {
        for (const { table, id } of frame.removals) {
          subscription.held.delete(heldKey(table, id))
        }

        for (const { table, id, version, form } of frame.upserts) {
          subscription.held.set(heldKey(table, id), { version, form })
        }
      }
    }

    then()
  })
}

export class Subscriptions {
  /** Each connection's subscriptions, by its id, then by region. */
  readonly #byConnection = new Map<string, Map<string, Subscription>>()

  /** The subscription of connection `connection` to `region`, if any. */
  get(connection: string, region: string): Subscription | undefined {
    return this.#byConnection.get(connection)?.get(region)
  }

  /** Every subscription to `region`, whatever its connection. */
  ofRegion(region: string): Subscription[] {
    return [...this.#byConnection.values()].flatMap((byRegion) => {
      const subscription = byRegion.get(region)

      return subscription === undefined ? [] : [subscription]
    })
  }

  /** Makes `subscription` the connection's subscription to its region, stopping the one before. */
  set(connection: string, subscription: Subscription): void {
    this.drop(connection, subscription.envelope.region)

    const known = this.#byConnection.get(connection) ?? new Map<string, Subscription>()

    known.set(subscription.envelope.region, subscription)
    this.#byConnection.set(connection, known)
  }

  /** Stops and forgets the connection's subscription to `region`, if any. */
  drop(connection: string, region: string): void {
    const byRegion = this.#byConnection.get(connection)

    byRegion?.get(region)?.outbound.stop()
    byRegion?.delete(region)
  }

  /** The connection is gone: its subscriptions stop and go. */
  forget(connection: string): void {
    for (const subscription of this.#byConnection.get(connection)?.values() ?? []) {
      subscription.outbound.stop()
    }

    this.#byConnection.delete(connection)
  }

  /** The ids of every connection with a subscription. */
  connections(): string[] {
    return [...this.#byConnection.keys()]
  }
}
