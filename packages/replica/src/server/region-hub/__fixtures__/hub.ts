import { LoroDoc, LoroMap, type VersionVector } from 'loro-crdt'

import type { DataError, LocalDb } from '@workspace/data'
import { interceptQueries, openTestDb } from '@workspace/data/testing'
import { CONTRACT_ROLES, defineAbilityFor, OWNER_ABILITY } from '@workspace/kernel'

import { replicaSchema } from '../../../__fixtures__/note'
import type { ServerMessage } from '../../../protocol'
import type { RegionRef } from '../../../region-doc'
import type { ReplicaSchema } from '../../../schema'
import { type ManualClock, manualClock } from '../../../testing/manual-clock'
import { createIdentity, deleteIdentity, nameIn } from '../../__fixtures__/log'
import { type RegionDatabases, singleDatabase } from '../../region-databases'
import { type Actor, RegionHub, type Subscriber } from '../hub'

/** The identity id of the owner of the private region the hub tests use. */
export const actor: Actor = { id: 'idn_a', ability: OWNER_ABILITY }

/** What a member of the organisation does through a subscription: the abilities its role gives. */
export function memberOf(id: string, role: 'member' | 'admin' = CONTRACT_ROLES.member): Actor {
  return { id, ability: defineAbilityFor({ id, role }, replicaSchema) }
}

/**
 * A document that holds what `holding` holds and writes as `owner`'s Loro peer: its next change
 * takes the counters `owner`'s next change takes, as a device that borrowed the peer would.
 */
export function underPeerOf(owner: LoroDoc, holding: LoroDoc): LoroDoc {
  const doc = new LoroDoc()

  doc.import(holding.export({ mode: 'snapshot' }))
  doc.setPeerId(owner.peerIdStr)

  return doc
}

/** The record id of that identity, which is also the id of its private region. */
export const owner = `identity:${actor.id}`

export const region: RegionRef = { kind: 'private', id: owner }

/**
 * The tables the hub's tests write: the profile and note schema, and the owner's entries, which
 * only the server creates, changes and deletes but for `read_at`, left to the owner's devices.
 */
export const hubSchema: ReplicaSchema = {
  ...replicaSchema,
  entry: {
    region: 'private',
    fields: {
      identity: { kind: 'record', table: 'identity' },
      kind: { kind: 'plain' },
      event_at: { kind: 'datetime' },
      event_order: { kind: 'plain' },
      read_at: { kind: 'datetime' },
    },
    serverOwned: { deviceFields: ['read_at'] },
  },
}

/** The owner's entry `id` as a document holds it; undefined when it holds none. */
export function entryIn(doc: LoroDoc, id: string): Readonly<Record<string, unknown>> | undefined {
  const records = doc.getMap('records').toJSON() as Record<string, Record<string, unknown>>

  return records[`entry/${id}`]
}

/** Removes the owner's identity from the hub's database, as an account's teardown does. */
export async function removeOwner(local: LocalDb): Promise<void> {
  await deleteIdentity(local, actor.id)
}

/** A device's end of a subscription: what it received, and its copy of the region's document. */
export interface TestSubscriber extends Subscriber {
  readonly received: ServerMessage[]
  readonly doc: LoroDoc
}

export interface HubFixture {
  readonly hub: RegionHub
  readonly clock: ManualClock
  readonly local: LocalDb
  /** What the hub reported through `onError`. */
  readonly errors: DataError[]
}

export interface HubFixtureOptions {
  readonly compactionLogLimit?: number
  /** Runs before every query the hub sends: it may hold the query or fail it. */
  readonly intercept?: (text: string) => void | Promise<void>
  /** The databases the hub keeps its regions in; the fixture's database for every region by default. */
  readonly databases?: (local: LocalDb) => RegionDatabases
  /** The replicated tables the hub knows; the fixture's profile and note tables by default. */
  readonly schema?: ReplicaSchema
}

/** The version of each subscriber's document right after it last imported what the hub sent. */
const imported = new WeakMap<LoroDoc, VersionVector>()

const opened: HubFixture[] = []

/** Databases a test opened beside its hub's, closed with the hubs. */
const others: LocalDb[] = []

/** A subscriber whose document imports every `updates` message it receives. */
export function subscriber(id: string): TestSubscriber {
  const doc = new LoroDoc()
  const received: ServerMessage[] = []

  imported.set(doc, doc.version())

  return {
    id,
    received,
    doc,
    send(message) {
      received.push(message)

      if (message.type === 'updates') {
        doc.import(message.bytes)
        imported.set(doc, doc.version())
      }
    },
  }
}

/**
 * Names the profile in a subscriber's document, creating it for `identity` (the owner by
 * default) when it is missing, and exports every change made since the document last
 * imported from the hub, as a device's outbox would push them.
 */
export function editFrom(doc: LoroDoc, name: string, identity: string = owner): Uint8Array {
  const record = doc.getMap('records').getOrCreateContainer('profile/prf_1', new LoroMap())

  record.set('identity', identity)
  record.set('email', 'ann@example.test')
  record.set('name', name)
  doc.commit()

  return sinceImport(doc)
}

/**
 * Sets one field of the profile a subscriber's document holds, and exports every change made
 * since the document last imported from the hub, as a device's outbox would push them.
 */
export function setFrom(doc: LoroDoc, field: string, value: string): Uint8Array {
  doc.getMap('records').getOrCreateContainer('profile/prf_1', new LoroMap()).set(field, value)
  doc.commit()

  return sinceImport(doc)
}

/** Every change a subscriber's document made since it last imported from the hub. */
function sinceImport(doc: LoroDoc): Uint8Array {
  const from = imported.get(doc)

  if (!from) {
    throw new Error('the document does not belong to a test subscriber')
  }

  return doc.export({ mode: 'update', from })
}

export function snapshotOf(doc: LoroDoc): Uint8Array {
  return doc.export({ mode: 'snapshot' })
}

/** The document the last full snapshot the subscriber received holds. */
export function snapshotIn(device: TestSubscriber): LoroDoc {
  const snapshot = device.received.findLast((m) => m.type === 'updates' && m.snapshot)

  if (snapshot?.type !== 'updates') {
    throw new Error(`${device.id} received no snapshot`)
  }

  const doc = new LoroDoc()

  doc.import(snapshot.bytes)

  return doc
}

/** The profile's name in the last full snapshot the subscriber received. */
export function nameInSnapshot(device: TestSubscriber): unknown {
  return nameIn(snapshotIn(device))
}

/** A fresh embedded database of its own, closed with the hubs. */
export async function openDatabase(): Promise<LocalDb> {
  const local = (await openTestDb())._unsafeUnwrap()

  others.push(local)

  return local
}

/**
 * A hub of the profile, note and entry schema on a fresh embedded database that holds the
 * owner's identity, with a manual clock.
 */
export async function openHub(options: HubFixtureOptions = {}): Promise<HubFixture> {
  const local = (await openTestDb())._unsafeUnwrap()

  await createIdentity(local, actor.id)

  const clock = manualClock()
  const errors: DataError[] = []
  const served = options.intercept ? interceptQueries(local, options.intercept) : local
  const hub = new RegionHub({
    databases: options.databases ? options.databases(served) : singleDatabase(served),
    schema: options.schema ?? hubSchema,
    clock,
    onError: (error) => errors.push(error),
    ...(options.compactionLogLimit === undefined
      ? {}
      : { compactionLogLimit: options.compactionLogLimit }),
  })
  const fixture = { hub, clock, local, errors }

  opened.push(fixture)

  return fixture
}

/** Two devices of the owner subscribed to the owner's empty private region. */
export async function hubWithTwoSubscribers(options: HubFixtureOptions = {}) {
  const fixture = await openHub(options)
  const a = subscriber('a')
  const b = subscriber('b')

  for (const device of [a, b]) {
    ;(await fixture.hub.subscribe(region, actor, device, null))._unsafeUnwrap()
  }

  return { ...fixture, a, b }
}

/**
 * A region whose device `a` pushed one batch per name, in order; `doc` is that device's
 * document, which holds the whole history, and `fresh` a device that has not subscribed yet.
 */
export async function hubWithHistory(names: readonly string[], options: HubFixtureOptions = {}) {
  const fixture = await openHub(options)
  const a = subscriber('a')

  ;(await fixture.hub.subscribe(region, actor, a, null))._unsafeUnwrap()

  for (const [index, name] of names.entries()) {
    ;(await fixture.hub.push(region.id, a, index + 1, [editFrom(a.doc, name)]))._unsafeUnwrap()
  }

  return { ...fixture, a, doc: a.doc, fresh: subscriber('fresh') }
}

/** Closes every hub opened since the last call, then its database and the others opened beside it. */
export async function closeHubs(): Promise<void> {
  for (const { hub, local } of opened.splice(0)) {
    await hub.close()
    await local.close()
  }

  for (const local of others.splice(0)) {
    await local.close()
  }
}
