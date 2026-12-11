/**
 * A scenario's cast: a letter per browser, the last of which may be a group, `D+`: that device and
 * the ones after it, each another browser. None of the group's devices, the first included, is
 * named alone: a step names them together, opening with `On devices <X> onward`, from the group's
 * letter or one before it. One such step sizes the group: the one that ends at an invariant's
 * count (`..., until <words> [invariant:<name>.<value>] <words>`), followed by the devices that
 * count covers (`: A and C onward`), so the group holds the count less the devices counted before
 * it (`./group-size`). How a text names devices, alone or together, is `./device-list`'s. The
 * check, the schema, the coverage's walk and the scaffold read the cast through these.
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

/**
 * Words of one clause: no bracket, no `,`, `;`, `.` or `:`, and no `and`, `or` or `then` that joins
 * another.
 */
const CLAUSE_WORDS = String.raw`(?:(?!\b(?:and|or|then)\b)[^[\],;.:])*`

/** A count clause: `, until`, its words, the count, its words, then `:` and what follows it. */
const COUNT_CLAUSE = new RegExp(
  String.raw`, until ${CLAUSE_WORDS}(\[invariant:[^\]]*\])${CLAUSE_WORDS}(?::(.*))?$`,
  'y',
)

/** Where a text's last clause that opens with `, until` starts. */
const UNTIL = ', until '

/**
 * The invariant's count a text ends at, and the devices that count covers: its last clause that
 * opens with `, until` (an earlier one, whatever follows its colon, is no count clause), then
 * words of that clause, the count, and words of that clause, then `:` and the devices counted up to
 * the text's end (`, until the account is signed in on
 * [invariant:device-limit.limit] devices: A and C onward`). A bracket, a `,`, a `;`, a `.`, a `:`,
 * an `and`, an `or` or a `then` on either side of the count ends the clause before it. The list is
 * undefined when the text ends at the clause (a sizing step the check refuses for it), and otherwise
 * whatever follows the colon as written, its space and any bracket included (` A and C onward`),
 * for `countedIn` to read or refuse.
 */
export function countClauseOf(
  text: string,
): { count: Reference; list: string | undefined } | undefined {
  const last = text.lastIndexOf(UNTIL)

  COUNT_CLAUSE.lastIndex = last

  const clause = last === -1 ? null : COUNT_CLAUSE.exec(text)
  const count = clause?.[1] === undefined ? undefined : referencesIn(clause[1]).references[0]

  return count === undefined ? undefined : { count, list: clause?.[2] }
}

/** The invariant's count a text ends at (`countClauseOf`), the devices it counts aside. */
export const stopCountOf = (text: string): Reference | undefined => countClauseOf(text)?.count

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
