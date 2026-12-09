import { LoroDoc } from 'loro-crdt'

import { fieldText } from './field-document'
import type { RowValue } from './messages'
import type { BaseRow, OutboxEntry, ViewRow } from './row-local-store.port'
import { type Stamp, stampOrder } from './stamps'

/**
 * The row the view shows: the base with the pending commands merged on top in their order, per
 * scalar field the set with the greater stamp, per text field the base's document with every
 * pending operation imported (the field's value its text). None when a pending command deletes
 * it, or when there is neither a base nor a pending create. The version stays the base's (0 for a
 * create not taken yet); a reader's row keeps no stamp and no document.
 */
export function mergeView(
  table: string,
  id: string,
  base: BaseRow | undefined,
  pending: readonly OutboxEntry[],
): ViewRow | null {
  if (pending.some(({ op }) => op === 'delete') || (base === undefined && pending.length === 0)) {
    return null
  }

  const values: Record<string, RowValue> = { ...base?.values }
  const stamps: Record<string, Stamp> = { ...base?.stamps }
  const documents = new Map<string, LoroDoc>()
  const documentOf = (field: string) => {
    const known = documents.get(field)

    if (known !== undefined) {
      return known
    }

    const stored = base?.documents?.[field]
    const doc = stored === undefined ? new LoroDoc() : LoroDoc.fromSnapshot(stored)

    documents.set(field, doc)

    return doc
  }

  for (const entry of pending) {
    for (const set of entry.sets) {
      const known = Object.hasOwn(stamps, set.field) ? stamps[set.field] : undefined

      if (stampOrder(set.stamp, known) > 0) {
        values[set.field] = set.value
        stamps[set.field] = set.stamp
      }
    }

    for (const { field, update } of entry.documents) {
      documentOf(field).import(update)
    }
  }

  for (const [field, doc] of documents) {
    values[field] = fieldText(doc).toString()
  }

  const row = { table, id, version: base?.version ?? 0, values }

  return base?.form === 'plain'
    ? row
    : {
        ...row,
        stamps,
        documents: {
          ...base?.documents,
          ...Object.fromEntries(
            [...documents].map(([field, doc]) => [field, doc.export({ mode: 'snapshot' })]),
          ),
        },
      }
}
