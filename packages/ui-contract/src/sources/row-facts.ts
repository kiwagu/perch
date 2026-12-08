/**
 * The row facts an item's element tells (`data-row-<field>`), held to the entry conditions under
 * the item (`entry`): the settled-state check judges each entry by them, so an item that holds an
 * anchor with an entry condition renders the facts `rowFactsOf` derives, as the settled check
 * wants them: each field those conditions name, the read rule's visible field, and the entity's
 * owner field when one of those anchors is `own` or the entity has a read rule. A literal or an
 * expression, as `data-id` is. Strict only: in ahead mode the app may lag the contract.
 */

import { entryOf, isUnder, rowFactsOf } from '../anchors'
import { own } from '../check'
import type { Model, Problem, ScreensFile } from '../files'

import type { Collected } from './collect'

interface Place {
  readonly file: string
  readonly line: number
}

export interface RowFacts {
  readonly collected: readonly Collected[]
  readonly screens: ScreensFile
  readonly model: Model
  /** The first place each anchor a source renders as a literal is written. */
  readonly rendered: ReadonlyMap<string, Place>
}

/** What an item's element must tell: each field, and which anchor or rule reads it. */
type Wanted = Map<string, string>

export function rowFactProblems({ collected, screens, model, rendered }: RowFacts): Problem[] {
  const wanted = new Map<string, { entity: string; fields: Wanted }>()

  for (const screen of screens.screens) {
    const names = Object.keys(screen.anchors)
    /** The declared anchors `anchor` is or is declared under, as the settled check reads them. */
    const over = (anchor: string) => names.filter((name) => isUnder(name, anchor))
    const conditioned = names.filter((anchor) =>
      over(anchor).some((name) => own(screen.anchors, name)?.entry !== undefined),
    )

    for (const anchor of conditioned) {
      const item = entryOf(anchor, screen.anchors)
      const dataId = item === undefined ? undefined : own(screen.anchors, item)?.dataId
      const entity = dataId === undefined ? undefined : own(model.entities, dataId)

      if (item === undefined || entity === undefined) {
        continue
      }

      const defs = over(anchor).flatMap((name) => own(screen.anchors, name) ?? [])
      const fields = wanted.get(item)?.fields ?? new Map<string, string>()
      const isOwn = defs.some((def) => def.own === true)

      for (const field of rowFactsOf(defs, entity)) {
        const why = defs.some((def) => def.entry?.[field] !== undefined)
          ? `which the entry condition of ${anchor} reads`
          : field === entity.owner
            ? `the owner of its row, which ${isOwn ? `the own of ${anchor}` : `the read rule of ${entity.name}`} reads`
            : `which the read rule of ${entity.name} reads`

        fields.set(field, fields.get(field) ?? why)
      }

      wanted.set(item, { entity: entity.name, fields })
    }
  }

  const told = new Set(
    collected.flatMap(({ rows }) => rows.map(({ anchor, field }) => `${anchor} ${field}`)),
  )

  return [...wanted].flatMap(([item, { fields }]) => {
    const place = rendered.get(item)

    return place === undefined
      ? []
      : [...fields]
          .filter(([field]) => !told.has(`${item} ${field}`))
          .sort(([one], [other]) => one.localeCompare(other, 'en'))
          .map(([field, why]) => ({
            ...place,
            message: `${item} renders no data-row-${field}, ${why}: add data-row-${field}={<the row's ${field}>}`,
          }))
  })
}
