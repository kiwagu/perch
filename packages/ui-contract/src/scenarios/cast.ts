/**
 * A scenario's cast: a letter per browser, the last of which may be a group, `D+`: that device and
 * the ones after it, each another browser. The group's devices after its first are never named
 * alone: a step names them together, opening with `On devices <X> onward`, from the group's letter
 * or one before it. One such step sizes the group: the one that stops at an invariant's count
 * (`... until [invariant:<name>.<value>] ...`), so the group holds the devices it needs past the
 * letters before it. The check, the schema, the coverage's walk and the scaffold read the cast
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

/** The invariants' counts a text stops at: those it names after its `until`. */
export function stopCountsIn(text: string): Reference[] {
  const until = /\buntil\b/.exec(text)

  return until === null
    ? []
    : referencesIn(text.slice(until.index)).references.filter(({ kind }) => kind === 'invariant')
}

/**
 * The indexes of the steps that size the cast's group: each opens with `On devices <X> onward`, X
 * a letter of the cast at or before the group's, and stops at an invariant's count. None when
 * the cast has no group.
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
          stopCountsIn(step).length > 0
          ? [index]
          : []
      })
}

/**
 * Each letter a text names a device by, once, in order: `On device E`, `Device E:`, `device E's`,
 * `devices E onward`, `browser E`.
 */
export const lettersNamedIn = (text: string): string[] => [
  ...new Set(
    [...text.matchAll(/\b(?:[Dd]evices?|[Bb]rowsers?) ([A-Z])\b/g)].map(
      ([, letter = '']) => letter,
    ),
  ),
]
