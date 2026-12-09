/**
 * The columns a table delivered by rows (`-- @read`) keeps beside its own fields: the version only
 * the server sets, the stamp of the write that set each plain field, and for each mergeable text
 * its own small document, whose text is the field. Their names live here alone: the replica reads
 * them from the metadata modeling emits, so no mechanism names a column, and none of them is a
 * field of the table's entity.
 */

import type { CrdtKind } from './schema-structure'

export const ROW_VERSION_COLUMN = 'row_version'

export const ROW_STAMPS_COLUMN = 'row_stamps'

/** The column that holds the document of the mergeable text `field`. */
export const documentColumnOf = (field: string): string => `${field}_doc`

/** Where a table delivered by rows keeps its version, its stamps and each text's document. */
export interface RowColumns {
  /** The prefix of the table's ids (`-- @id`), which a device's new row id starts with. */
  readonly idPrefix: string
  readonly version: string
  readonly stamps: string
  /** Each mergeable text field, with the column of its document. */
  readonly documents: Readonly<Record<string, string>>
}

/** The columns of a table delivered by rows whose ids start with `idPrefix`. */
export function rowColumnsOf(
  idPrefix: string,
  crdt: Readonly<Record<string, CrdtKind>> | undefined,
): RowColumns {
  const documents: Record<string, string> = {}

  for (const [field, kind] of Object.entries(crdt ?? {})) {
    if (kind === 'text') {
      documents[field] = documentColumnOf(field)
    }
  }

  return { idPrefix, version: ROW_VERSION_COLUMN, stamps: ROW_STAMPS_COLUMN, documents }
}

/** The names of a table's row columns: its version, its stamps and its documents. */
export function rowColumnNames(columns: RowColumns): ReadonlySet<string> {
  return new Set([columns.version, columns.stamps, ...Object.values(columns.documents)])
}

/**
 * The type each row column must have: as a table declares it, and as the database prints it
 * back (an `option<T>` as `none | T`).
 */
function wantedKinds(
  columns: RowColumns,
): ReadonlyArray<readonly [column: string, declared: string, printed: string]> {
  return [
    [columns.version, 'int', 'int'],
    [columns.stamps, 'option<object>', 'none | object'],
    ...Object.values(columns.documents).map(
      (column) => [column, 'option<bytes>', 'none | bytes'] as const,
    ),
  ]
}

/**
 * What a table delivered by rows lacks or types otherwise among its row columns, one line each,
 * naming the column: nothing when it defines them all as they must be.
 */
export function rowColumnsProblems(
  table: string,
  columns: RowColumns,
  fields: ReadonlyArray<{ readonly name: string; readonly kind: string }>,
): string[] {
  const kinds = new Map(fields.map((field) => [field.name, field.kind]))

  return wantedKinds(columns).flatMap(([column, wanted, printed]) => {
    const kind = kinds.get(column)

    if (kind === undefined) {
      return [
        `table ${table}: a table delivered by rows (-- @read) needs the field ${column} ${wanted}`,
      ]
    }

    return kind === printed
      ? []
      : [
          `table ${table}: field ${column} is ${kind}, a table delivered by rows (-- @read) needs it ${wanted}`,
        ]
  })
}
