/**
 * A text field's own document on the row path: a small Loro document per field and row, kept in
 * the row beside its plain values, whose one root text is the field's value. Both the device and
 * the server read and write a field's text through it, so they agree on where the text lives.
 */

import type { LoroDoc, LoroText } from 'loro-crdt'

/** The name of the root text of a field's document. */
const FIELD_TEXT = 'text'

/** The text of a field's document. */
export function fieldText(doc: LoroDoc): LoroText {
  return doc.getText(FIELD_TEXT)
}
