import { LoroDoc } from 'loro-crdt'

import { fieldText } from '../../rows'

/** A field's stored document with a command's update imported into it, and what that did. */
export interface DocumentFork {
  readonly doc: LoroDoc
  /** The peers whose operations the update brought and the stored document lacked. */
  readonly peers: readonly string[]
  /** Whether the update brought operations the stored document lacked, whatever they read as. */
  readonly changed: boolean
  /**
   * Whether the update can be taken: none of its operations waits for one the stored document
   * lacks, and every one of them changes the field's text and nothing else.
   */
  readonly sound: boolean
}

/**
 * Imports `update` into a fork of a field's `stored` document (none: an empty one); undefined
 * when its bytes are no Loro update. The stored document itself is never changed.
 */
export function forkDocument(
  stored: Uint8Array | undefined,
  update: Uint8Array,
): DocumentFork | undefined {
  try {
    const doc = stored === undefined ? new LoroDoc() : LoroDoc.fromSnapshot(stored)
    const before = doc.version()
    const status = doc.import(update)
    const after = doc.version()
    const counters = before.toJSON()
    const peers = [...after.toJSON()]
      .filter(([peer, counter]) => counter > (counters.get(peer) ?? 0))
      .map(([peer]) => peer)
    const text = fieldText(doc).id
    const onlyText = doc
      .exportJsonUpdates(before, after)
      .changes.every((change) => change.ops.every((op) => op.container === text))

    return {
      doc,
      peers,
      changed: before.compare(after) !== 0,
      sound: (status.pending?.size ?? 0) === 0 && onlyText,
    }
  } catch {
    return undefined
  }
}
