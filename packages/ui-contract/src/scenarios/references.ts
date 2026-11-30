/**
 * The bracket references of a scenario's text: `[<anchor>]`, `[screen:<screen>]` (a place, by the
 * id of the screen whose binding opens it), `[/path]`, `[code:<code>]`,
 * `[state:<state>]`, `[value:<value>]`, `[mail:<action>]`, `[notice:<action>.<name>]` and
 * `[invariant:<name>.<value>]` (a count an invariant of the platform declares).
 * Anything else in brackets is a problem; whether a reference names something the contract
 * declares is the contract check's business.
 */

import { isAnchor } from '../anchors'

export type Reference = {
  kind: 'anchor' | 'screen' | 'route' | 'code' | 'state' | 'value' | 'mail' | 'notice' | 'invariant'
  value: string
  raw: string
}

const GROUP = /\[([^\]]*)\]/g
const PREFIXED = /^(screen|code|state|value|mail|notice|invariant):(.+)$/

function referenceOf(inner: string, raw: string): Reference | undefined {
  if (inner.startsWith('/')) {
    return { kind: 'route', value: inner, raw }
  }

  const prefixed = PREFIXED.exec(inner)

  if (
    prefixed?.[1] === 'screen' ||
    prefixed?.[1] === 'code' ||
    prefixed?.[1] === 'state' ||
    prefixed?.[1] === 'value' ||
    prefixed?.[1] === 'mail' ||
    prefixed?.[1] === 'notice' ||
    prefixed?.[1] === 'invariant'
  ) {
    return { kind: prefixed[1], value: prefixed[2] ?? '', raw }
  }

  return isAnchor(inner) ? { kind: 'anchor', value: inner, raw } : undefined
}

export function referencesIn(text: string): { references: Reference[]; problems: string[] } {
  const references: Reference[] = []
  const problems: string[] = []

  for (const [raw, inner = ''] of text.matchAll(GROUP)) {
    const reference = referenceOf(inner, raw)

    if (reference) {
      references.push(reference)
    } else {
      problems.push(
        `not an anchor, a screen, a route, a code, a state, a value, a mail, a notice or an invariant's count: "${inner}"`,
      )
    }
  }

  return { references, problems }
}
