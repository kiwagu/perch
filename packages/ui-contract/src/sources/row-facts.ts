/**
 * The row facts an item's element tells (`data-row-<field>`), held to the entry conditions under
 * the item (`entry`): the settled-state check judges each entry by them, so an item that holds an
 * anchor with an entry condition renders each field those conditions name and its entity's owner
 * field, when one of those anchors is `own` or the entity has a read rule. A literal or an
 * expression, as `data-id` is. Strict only: in ahead mode the app may lag the contract.
 */

import { entryOf } from '../anchors'
import { declaredAnchors, own } from '../check'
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

  for (const { anchor, def, screen } of declaredAnchors(screens)) {
    const item = def.entry === undefined ? undefined : entryOf(anchor, screen.anchors)
    const dataId = item === undefined ? undefined : own(screen.anchors, item)?.dataId
    const entity = dataId === undefined ? undefined : own(model.entities, dataId)

    if (item === undefined || entity === undefined) {
      continue
    }

    const fields = wanted.get(item)?.fields ?? new Map<string, string>()

    for (const field of Object.keys(def.entry ?? {})) {
      fields.set(field, fields.get(field) ?? `which the entry condition of ${anchor} reads`)
    }

    if (entity.owner !== undefined && (def.own === true || entity.read !== undefined)) {
      fields.set(
        entity.owner,
        fields.get(entity.owner) ??
          `the owner of its row, which ${def.own === true ? `the own of ${anchor}` : `the read rule of ${entity.name}`} reads`,
      )
    }

    wanted.set(item, { entity: entity.name, fields })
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
