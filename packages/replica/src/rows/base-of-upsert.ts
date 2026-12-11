import type { RowUpsert } from './messages'
import type { BaseRow } from './row-local-store.port'

/** An upsert the server sent, as the row's base: what a device holds of the row. */
export function baseOfUpsert({ stamps, documents, ...upsert }: RowUpsert): BaseRow {
  return {
    ...upsert,
    ...(stamps === undefined ? {} : { stamps }),
    ...(documents === undefined ? {} : { documents }),
  }
}
