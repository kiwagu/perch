import type { Ability } from '@workspace/kernel'

import type { RowForm, RowUpsert } from '../../rows'

import type { StoredRow } from './row-store.port'
import type { HeldRow } from './visible-diff'

/**
 * The form of a row a member receives: `writer`, with the stamps and the documents a write merges
 * with, when its ability lets it update the row; `plain` otherwise, so a reader never receives a
 * document's history or a field's stamp.
 */
export function formOf(
  ability: Ability,
  table: string,
  row: Readonly<Record<string, unknown>>,
): RowForm {
  return ability.can('update', table, row) ? 'writer' : 'plain'
}

/** A row as a member receives it in `held`'s form: a reader's carries no stamp and no document. */
export function toUpsert(row: StoredRow, held: HeldRow): RowUpsert {
  const plain = {
    table: row.table,
    id: row.id,
    version: row.version,
    form: held.form,
    values: { ...row.values },
  }

  return held.form === 'writer'
    ? { ...plain, stamps: { ...row.stamps }, documents: { ...row.documents } }
    : plain
}
