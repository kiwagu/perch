/**
 * A scenario's cast: a letter per browser, the last of which may be a group, `D+`: that device and
 * the ones after it, each another browser. None of the group's devices, the first included, is
 * named alone: a step names them together, opening with `On devices <X> onward`, from the group's
 * letter or one before it. One such step sizes the group: the one that ends at an invariant's
 * count (`..., until <words> [invariant:<name>.<value>] <words>`), so the group holds the devices
 * it needs past the letters before it. The check, the schema, the coverage's walk and the scaffold read the cast
 * through these.
 */

import { type Reference, referencesIn } from './references'

/** The mark that ends a group's key: `D+`. */
export const GROUP_MARK = '+'

/** The letter of a key of the cast: `D` for `D` and for the group `D+`. */
export const letterOf = (key: string): string =>
  key.endsWith(GROUP_MARK) ? key.slice(0, -GROUP_MARK.length) : key

/** The key of the cast's group (`D+`), or undefined when it has none. */
export const groupOf = (devices: Readonly<Record<string, string>>): string | undefined =>
  Object.keys(devices).find((key) => key.endsWith(GROUP_MARK))

/** The letter a text opens by naming devices together from: `C` in `On devices C onward in turn`. */
export const onwardFrom = (text: string): string | undefined =>
  /^On devices ([A-Z]) onward\b/.exec(text)?.[1]

/** Words of one clause: no bracket, no `,`, `;` or `.`, and no `and`, `or` or `then` that joins another. */
const CLAUSE_WORDS = String.raw`(?:(?!\b(?:and|or|then)\b)[^[\],;.])*`

/**
 * The invariant's count a text ends at: its last clause opens with `, until`, then words of that
 * clause, the count, and words of that clause up to its end (`, until the account is signed in on
 * [invariant:device-limit.limit] devices`); a bracket, a `,`, a `;`, a `.`, an `and`, an `or` or a
 * `then` on either side of the count ends the clause before it.
 */
export function stopCountOf(text: string): Reference | undefined {
  const clause = new RegExp(
    String.raw`, until ${CLAUSE_WORDS}(\[invariant:[^\]]*\])${CLAUSE_WORDS}$`,
  ).exec(text)

  return clause?.[1] === undefined ? undefined : referencesIn(clause[1]).references[0]
}

/**
 * The indexes of the steps that size the cast's group: each opens with `On devices <X> onward`, X
 * a letter of the cast at or before the group's, and ends at an invariant's count
 * (`stopCountOf`). None when the cast has no group.
 */
export function sizingStepsOf(scenario: {
  readonly devices: Readonly<Record<string, string>>
  readonly steps: readonly string[]
}): number[] {
  const group = groupOf(scenario.devices)
  const letters = Object.keys(scenario.devices).map(letterOf)

  return group === undefined
    ? []
    : scenario.steps.flatMap((step, index) => {
        const from = onwardFrom(step)

        return from !== undefined &&
          from <= letterOf(group) &&
          letters.includes(from) &&
          stopCountOf(step) !== undefined
          ? [index]
          : []
      })
}

/**
 * The letters of the group's devices, at and after `group`, that a text names alone, once, in
 * order: `device D`, `Device E:`, `browser E`, `devices E` and `devices E onward` past the
 * group's own letter; only `devices <group> onward` and an onward phrase from before it name them
 * together.
 */
export function namedAloneIn(text: string, group: string): string[] {
  const named = [
    ...text.matchAll(/\b(?:([Dd]evice|[Bb]rowser)|[Dd]evices|[Bb]rowsers) ([A-Z])\b( onward\b)?/g),
  ].flatMap(([, singular, letter = '', onward]) =>
    letter > group || (letter === group && (singular !== undefined || onward === undefined))
      ? [letter]
      : [],
  )

  return [...new Set(named)]
}
