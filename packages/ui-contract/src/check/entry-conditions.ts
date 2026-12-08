/**
 * The entry conditions of the anchors (`entry`): an anchor that shows on an entry of a list only
 * while the entry's row holds one of the listed values in each field it names. It sits inside an
 * item or a row (`entryOf`) whose `dataId` names an entity of the model, and each field it names
 * is a field of that entity with an `enum`, each value one of the enum's, named once; a condition
 * anywhere else is refused, at the anchor's `entry`.
 */

import { entryOf } from '../anchors'
import type { Problem } from '../files'

import { type Contract, declaredAnchors, locate, own } from './contract'

const NOT_IN_ENTRY =
  'entry holds on the row of the item it sits in: declare it on an anchor inside an item or a row with a dataId'

export function entryConditionProblems({ screens, model }: Contract): Problem[] {
  const inScreens = locate(screens)

  return declaredAnchors(screens).flatMap(({ anchor, def, screen, at }) => {
    const { entry } = def

    if (entry === undefined) {
      return []
    }

    const here = [...at, 'entry']
    const item = entryOf(anchor, screen.anchors)

    if (item === undefined) {
      return [inScreens(here, NOT_IN_ENTRY)]
    }

    const dataId = own(screen.anchors, item)?.dataId

    if (dataId === undefined) {
      return [
        inScreens(
          here,
          `entry reads the row of "${item}", which has no dataId: give the item the entity it shows`,
        ),
      ]
    }

    const entity = own(model.entities, dataId)

    if (entity === undefined) {
      return [
        inScreens(
          here,
          `entry reads the row of "${item}", whose dataId "${dataId}" is no entity of the model: give the item the entity it shows`,
        ),
      ]
    }

    if (Object.keys(entry).length === 0) {
      return [
        inScreens(
          here,
          `names no field: name a field of ${entity.name} with the values it shows under, or remove entry`,
        ),
      ]
    }

    return Object.entries(entry).flatMap(([name, values]) => {
      const field = own(entity.fields, name)

      if (field === undefined) {
        return [inScreens([...here, name], `"${name}" is no field of ${entity.name}`)]
      }

      if (field.enum === undefined) {
        return [
          inScreens(
            [...here, name],
            `"${name}" of ${entity.name} has no enum: an entry condition names values of an enum field`,
          ),
        ]
      }

      if (values.length === 0) {
        return [
          inScreens(
            [...here, name],
            `names no value: list the values of ${entity.name}.${name} it shows under`,
          ),
        ]
      }

      const allowed = field.enum.map(String)

      return values.flatMap((value, index) => [
        ...(allowed.includes(value)
          ? []
          : [
              inScreens(
                [...here, name, index],
                `"${value}" is no value of ${entity.name}.${name}: ${allowed.join(', ')}`,
              ),
            ]),
        ...(values.indexOf(value) < index
          ? [inScreens([...here, name, index], `"${value}" is named twice`)]
          : []),
      ])
    })
  })
}
