/**
 * An entry condition (`entry` on an anchor): the anchor shows on an entry of a list only while the
 * entry's row holds one of the listed values in each field named, together with its `roles` and
 * `own`. It reads the row of the item it sits in (`entryOf`), whose `dataId` names the entity.
 * Browser-safe: the settled-state check judges each item by it.
 */

import { entryOf } from './entries'

/** Per field of the item's entity, the values under which the anchor shows; all fields hold. */
export type EntryCondition = Readonly<Record<string, readonly string[]>>

/** What an entry condition reads of the anchors of its screen. */
type Declared = Readonly<Record<string, { readonly kind: string; readonly dataId?: string }>>

/**
 * The entity whose row `anchor` reads: the `dataId` of the item or row it sits in among
 * `anchors`; none for an anchor in no entry, or in one that names nothing.
 */
export function entityOfEntry(anchors: Declared, anchor: string): string | undefined {
  const item = entryOf(anchor, anchors)

  return item === undefined ? undefined : anchors[item]?.dataId
}
