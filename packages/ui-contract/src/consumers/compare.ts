/**
 * What the e2e tests name against the contract: every anchor a known one (declared, or
 * derived from a declared base with a suffix it lists in `derived`), every code a code of the
 * vocabulary, every state one of its states and every value one of its choice values, or `show`
 * or `hide` once an input renders a visibility-button, as the scenarios check resolves its
 * bracket references; and a code, a state or a value asserted on an anchor one that anchor
 * carries, paired as the scenarios check pairs a bracket with its anchor; a row fact
 * (`data-row-<field>`) asserted on an item, a field of its entity holding one of its values. The
 * problems carry `file:line`, sorted.
 */

import { ENTRY_KINDS } from '../anchors'
import { type Contract, own, pairingResolver, referenceResolver } from '../check'
import { type Problem, sortProblems } from '../files'

import type { Consumed } from './scan'

export function compareConsumers(consumed: readonly Consumed[], contract: Contract): Problem[] {
  const resolve = referenceResolver(contract)
  const pair = pairingResolver(contract)

  return sortProblems(
    consumed.flatMap(({ file, literals, rows, problems }) => [
      ...problems,
      ...rows.flatMap(({ field, value, line, of }) => {
        const unresolved =
          of === undefined
            ? unplacedRowFactProblem(contract, field, value)
            : rowFactProblem(contract, field, value, of)

        return unresolved === undefined ? [] : [{ file, line, message: unresolved }]
      }),
      ...literals.flatMap(({ kind, value, line, of }) => {
        const reference = { kind, value, raw: JSON.stringify(value) }
        const unresolved = resolve(reference) ?? pair(reference, of)

        return unresolved === undefined ? [] : [{ file, line, message: unresolved }]
      }),
    ]),
  )
}

/**
 * What is wrong with the row fact `data-row-<field>` asserted on `of`, holding `value` when the test
 * writes it: it is asserted on an item or a row of a screen whose `dataId` names an entity of the
 * model, names a field of that entity, and a value written is one of the field's `enum` where it
 * has one; none when it holds.
 */
function rowFactProblem(
  contract: Contract,
  field: string,
  value: string | undefined,
  of: string,
): string | undefined {
  const screen = contract.screens.screens.find((candidate) => own(candidate.anchors, of))
  const def = screen === undefined ? undefined : own(screen.anchors, of)

  if (def === undefined || !ENTRY_KINDS.has(def.kind)) {
    return `data-row-${field} is asserted on ${of}, which is no item or row: the item of a row tells its facts`
  }

  const entity = def.dataId === undefined ? undefined : own(contract.model.entities, def.dataId)

  if (entity === undefined) {
    return `data-row-${field} is asserted on ${of}, whose dataId names no entity of the model`
  }

  const declared = own(entity.fields, field)

  if (declared === undefined) {
    return `data-row-${field}: "${field}" is no field of ${entity.name}, whose row ${of} tells`
  }

  const allowed = declared.enum?.map(String)

  return value === undefined || allowed === undefined || allowed.includes(value)
    ? undefined
    : `data-row-${field}: "${value}" is no value of ${entity.name}.${field}: ${allowed.join(', ')}`
}

/**
 * What is wrong with the row fact `data-row-<field>` asserted on a locator the check cannot read
 * (a helper's, a variable's): it is held to the entities whose rows an item of a screen tells, by
 * its `dataId`. The field is a field of one of them, and a value written one of the field's
 * `enum` values in one that has it; none when it holds.
 */
function unplacedRowFactProblem(
  contract: Contract,
  field: string,
  value: string | undefined,
): string | undefined {
  const names = [
    ...new Set(
      contract.screens.screens.flatMap((screen) =>
        Object.values(screen.anchors).flatMap(({ kind, dataId }) =>
          ENTRY_KINDS.has(kind) && dataId !== undefined && own(contract.model.entities, dataId)
            ? [dataId]
            : [],
        ),
      ),
    ),
  ].sort()
  const holding = names.flatMap((name) => {
    const declared = own(contract.model.entities, name)?.fields[field]

    return declared === undefined ? [] : [{ name, allowed: declared.enum?.map(String) }]
  })

  if (holding.length === 0) {
    return `data-row-${field}: "${field}" is no field of ${names.join(', ')}, the ${names.length === 1 ? 'entity' : 'entities'} whose rows the items tell`
  }

  if (
    value === undefined ||
    holding.some(({ allowed }) => allowed === undefined || allowed.includes(value))
  ) {
    return undefined
  }

  const [first] = holding

  return `data-row-${field}: "${value}" is no value of ${first?.name}.${field}: ${first?.allowed?.join(', ')}`
}
