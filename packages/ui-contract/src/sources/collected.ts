/**
 * What the sources check collects of one file (`collectFromSource`): the anchors it writes, the
 * suffixes it derives, the codes it uses, the flags and facet props it puts on an anchor's element,
 * the row facts an item's element tells, and the problems found while reading it.
 */

import type { Problem } from '../files'

/**
 * What a view writes for a flag the contract decides: a boolean literal's value, or the source of
 * a name or a member passed as written (`localFlag`, `props.mark`).
 */
export type FlagValue = boolean | string

export interface Collected {
  file: string
  literals: Array<{ anchor: string; form: 'attribute' | 'prop' | 'key' | 'constant'; line: number }>
  /** The suffix of each `testIdFor()`, with its base when the call writes it as a literal. */
  derived: Array<{ suffix: string; base?: string; line: number }>
  codes: Array<{ code: string; form: 'attribute' | 'key' | 'map'; line: number }>
  /** `holdsInput` written on the element of an anchor, with the base of a derived one. */
  inputs: Array<{ anchor: string; base?: string; holdsInput: FlagValue; line: number }>
  /** `marksState` written on the element of an anchor, with the base of a derived one. */
  colours: Array<{ anchor: string; base?: string; marksState: FlagValue; line: number }>
  /**
   * A facet prop on the element of an anchor, with the base of a derived one, and its value as
   * written: an expression's source with each run of whitespace one space, a string with its
   * quotes, nothing for a bare attribute.
   */
  props: Array<{
    anchor: string
    base?: string
    name: FacetProp
    text: string
    line: number
    /** For `disabled`, the event its `!props.can(…)` asks about, where the file says (`asked-event.ts`). */
    asks?: string
    /** For `disabled`, written as one negated question to the machine with nothing beside it. */
    question?: true
    /** Supplied by a spread some branch of which leaves it out: never counted as present. */
    partial?: true
  }>
  /** A row fact, `data-row-<field>`, on the element of an anchor (an item's): the field it tells. */
  rows: Array<{ anchor: string; base?: string; field: string; line: number }>
  problems: Problem[]
}

/**
 * The props of a control's element whose value the contract decides (`facets.ts`): `aria-invalid`
 * and `disabled` it calls for, `maxLength`, `required` and `type` the kit takes from the field facts.
 */
export const FACET_PROPS = ['maxLength', 'required', 'type', 'aria-invalid', 'disabled'] as const

export type FacetProp = (typeof FACET_PROPS)[number]
