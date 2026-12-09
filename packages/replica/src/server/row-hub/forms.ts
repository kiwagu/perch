import type { Ability } from '@workspace/kernel'

import type { RowForm } from '../../rows'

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
