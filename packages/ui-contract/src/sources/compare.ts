/**
 * The anchors and codes of the sources against the contract: every literal is declared
 * once; the literals are exactly the anchors of the screen files, or with `ahead` a part of
 * them (the contract runs ahead of the app on a branch: a declared anchor not rendered yet is
 * allowed, a literal the contract lacks never is); no literal is another
 * literal plus a derived suffix (that one is built with `testIdFor()`); every code is in the
 * vocabulary, and every suffix of `testIdFor()` too, listed in the `derived` of an anchor of the
 * contract (of the base itself when the call writes it as a literal); a `holdsInput` or a
 * `marksState` written on a field (`opt-outs.ts`), a `maxLength` or a `required` on an element that
 * carries an anchor and a `type` on a text field (`facets.ts`) are problems, since the kit takes them from the contract's field facts, and the
 * `aria-invalid` and `disabled` of a control's element are held to the contract (`facets.ts`). The
 * problems carry `file:line`.
 */

import { baseOf } from '../anchors'
import { codesOf, type DeclaredAnchor, declaredAnchors, locate } from '../check'
import {
  type Model,
  type Problem,
  SCREENS_DIR,
  type ScreensFile,
  sortProblems,
  VOCABULARY_FILE,
  type Vocabulary,
} from '../files'

import type { Collected } from './collect'
import { facetProblems } from './facets'
import { optOutProblems } from './opt-outs'
import { rowFactProblems } from './row-facts'

interface Place {
  readonly file: string
  readonly line: number
}

const at = (place: Place, message: string): Problem => ({ ...place, message })

/** The first place of each literal, and a problem at every later one. */
function firstPlaces(collected: readonly Collected[]): {
  first: Map<string, Place>
  problems: Problem[]
} {
  const first = new Map<string, Place>()
  const problems: Problem[] = []

  for (const { file, literals } of collected) {
    for (const { anchor, line } of literals) {
      const earlier = first.get(anchor)

      if (earlier === undefined) {
        first.set(anchor, { file, line })
      } else {
        problems.push(
          at(
            { file, line },
            `"${anchor}" is declared twice; the first is at ${earlier.file}:${earlier.line}`,
          ),
        )
      }
    }
  }

  return { first, problems }
}

/**
 * The parts the sources derive with `testIdFor()`: each suffix is one of the vocabulary that an
 * anchor of the contract lists in `derived`, the base itself when the call writes it as a
 * literal. A part no anchor declares (a visibility-button no input lists) is never rendered.
 */
function partProblems(
  collected: readonly Collected[],
  contract: readonly DeclaredAnchor[],
  suffixes: readonly string[],
): Problem[] {
  const derivedBy = new Map(contract.map(({ anchor, def }) => [anchor, def.derived ?? []]))
  const listed = new Set(contract.flatMap(({ def }) => def.derived ?? []))
  const problemOf = (suffix: string, base: string | undefined, place: Place): Problem[] => {
    if (!suffixes.includes(suffix)) {
      return [at(place, `"${suffix}" is not a derived suffix of ${VOCABULARY_FILE}`)]
    }

    if (base === undefined) {
      return listed.has(suffix)
        ? []
        : [at(place, `"${suffix}": no anchor of ${SCREENS_DIR} lists it in its derived`)]
    }

    const call = `testIdFor("${base}", "${suffix}")`
    const derived = derivedBy.get(base)

    if (derived === undefined) {
      return [at(place, `${call}: "${base}" is not in ${SCREENS_DIR}`)]
    }

    return derived.includes(suffix)
      ? []
      : [at(place, `${call}: "${base}" does not list "${suffix}" in its derived`)]
  }

  return collected.flatMap(({ file, derived }) =>
    derived.flatMap(({ suffix, base, line }) => problemOf(suffix, base, { file, line })),
  )
}

export function compareWithContract(
  collected: readonly Collected[],
  screens: ScreensFile,
  vocabulary: Vocabulary,
  options: { readonly ahead?: boolean; readonly model?: Model } = {},
): Problem[] {
  const { first, problems: duplicates } = firstPlaces(collected)
  const contract = declaredAnchors(screens)
  const declared = new Set(contract.map(({ anchor }) => anchor))
  const suffixes = Object.keys(vocabulary.suffixes)
  const codes = codesOf(vocabulary, screens)

  const literalProblems = [...first].flatMap(([anchor, place]) => {
    const base = baseOf(anchor, suffixes)

    return [
      ...(declared.has(anchor)
        ? []
        : [at(place, `"${anchor}" is not in ${SCREENS_DIR}; add it there or rename it`)]),
      ...(base !== undefined && first.has(base)
        ? [
            at(
              place,
              `"${anchor}" is "${base}" plus the suffix "${anchor.slice(base.length + 1)}"; derive it with testIdFor()`,
            ),
          ]
        : []),
    ]
  })

  const inScreens = locate(screens)
  const unrendered = options.ahead
    ? []
    : contract
        .filter(({ anchor }) => !first.has(anchor))
        .map(({ at: path }) =>
          inScreens(path, 'declared in the contract, but no source renders it'),
        )

  const codeProblems = collected.flatMap(({ file, codes: used }) =>
    used
      .filter(({ code }) => !codes.has(code))
      .map(({ code, line }) => at({ file, line }, `"${code}" is not a code of ${VOCABULARY_FILE}`)),
  )

  const optOuts = optOutProblems({ collected, contract })
  const facets = facetProblems({
    collected,
    screens,
    rendered: first,
    ahead: options.ahead === true,
  })

  const rows =
    options.ahead === true || options.model === undefined
      ? []
      : rowFactProblems({ collected, screens, model: options.model, rendered: first })

  return sortProblems([
    ...collected.flatMap(({ problems }) => problems),
    ...duplicates,
    ...literalProblems,
    ...unrendered,
    ...partProblems(collected, contract, suffixes),
    ...codeProblems,
    ...optOuts,
    ...facets,
    ...rows,
  ])
}
