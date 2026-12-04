/**
 * Regions the server's record plans are tried on: the owner's private region with a table only
 * the server writes (`entry`, which leaves `read_at` to devices) and one it does not mark
 * (`item`), both ordered by `event_order`, and a table of tenant regions.
 */

import { LoroDoc, LoroMap } from 'loro-crdt'

import type { RegionRef } from '../../../region-doc'
import type { ReplicaSchema } from '../../../schema'

export const owner = 'identity:idn_a'

export const mine: RegionRef = { kind: 'private', id: owner }

const entryFields = {
  identity: { kind: 'record', table: 'identity' },
  kind: { kind: 'plain' },
  event_at: { kind: 'datetime' },
  event_order: { kind: 'plain' },
  read_at: { kind: 'datetime' },
} as const

export const schema: ReplicaSchema = {
  entry: { region: 'private', fields: entryFields, serverOwned: { deviceFields: ['read_at'] } },
  item: { region: 'private', fields: { ...entryFields, note: { kind: 'text' } } },
  note: { region: 'tenant', fields: { text: { kind: 'text' } } },
}

/** The mergeable map a device derives from a record's key; its id names the key. */
export const MERGEABLE = 'cid:root-🤝:'

/**
 * The server's document of the owner's region, holding `entry/ent_1` the server created with
 * `event_order` 1 and a read mark.
 */
export function regionWithEntry(): LoroDoc {
  const doc = new LoroDoc()
  const entry = doc.getMap('records').setContainer('entry/ent_1', new LoroMap())

  entry.set('identity', owner)
  entry.set('kind', 'role-changed')
  entry.set('event_at', '2026-12-04T09:00:00.000Z')
  entry.set('event_order', 1)
  entry.set('read_at', '2026-12-04T09:30:00.000Z')
  doc.commit()

  return doc
}

/** A copy of the document, as a device holds it, under a peer of its own. */
export function copyOf(doc: LoroDoc): LoroDoc {
  const copy = new LoroDoc()

  copy.import(doc.export({ mode: 'snapshot' }))

  return copy
}

/** A record as the document holds it. */
export function recordIn(
  doc: LoroDoc,
  entry: string,
): Readonly<Record<string, unknown>> | undefined {
  const records = doc.getMap('records').toJSON() as Record<string, Record<string, unknown>>

  return records[entry]
}

/** The id of the container the document holds a record in. */
export function containerOf(doc: LoroDoc, entry: string): string | undefined {
  const found: unknown = doc.getMap('records').get(entry)

  return found instanceof LoroMap ? found.id : undefined
}
