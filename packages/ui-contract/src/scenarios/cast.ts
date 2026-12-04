/**
 * A scenario's cast: a letter per browser, the last of which may be a group, `D+`: that device and
 * the ones after it, each another browser. None of the group's devices, the first included, is
 * named alone: a step names them together, opening with `On devices <X> onward`, from the group's
 * letter or one before it. One such step sizes the group: the one that ends at an invariant's
 * count (`..., until <words> [invariant:<name>.<value>] <words>`), followed by the devices that
 * count covers (`: A and C onward`), so the group holds the count less the devices counted before
 * it (`./group-size`). The check, the schema, the coverage's walk, the scaffold and the e2e tests
 * read the cast through these.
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
  String.raw`, until ${CLAUSE_WORDS}(\[invariant:[^\]]*\])${CLAUSE_WORDS}(?::([^[\]]*))?$`,
)

/**
 * The invariant's count a text ends at, and the devices that count covers: its last clause opens
 * with `, until`, then words of that clause, the count, and words of that clause, then `:` and the
 * devices counted up to the text's end (`, until the account is signed in on
 * [invariant:device-limit.limit] devices: A and C onward`). A bracket, a `,`, a `;`, a `.`, a `:`,
 * an `and`, an `or` or a `then` on either side of the count ends the clause before it. The list is
 * undefined when the text ends at the clause, the form before the list, and otherwise what follows
 * the colon as written, its space included (` A and C onward`), for `countedIn` to read.
 */
export function countClauseOf(
  text: string,
): { count: Reference; list: string | undefined } | undefined {
  const clause = COUNT_CLAUSE.exec(text)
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

/** A device's noun: `device`, `devices`, `browser`, `browsers`, capitalised at a text's start. */
const NOUN = String.raw`(?:[Dd]evice|[Bb]rowser)s?`

/** One item of a list of devices: a letter, or a range of letters (`C to K`, `C through K`). */
const ITEM = String.raw`[A-Z](?: (?:to|through) [A-Z])?`

/**
 * A list of devices: items joined by `, `, ` and `, `, and `, ` or ` and `, or `, an item after a
 * join maybe repeating the noun (`A and device E`).
 */
const ITEMS = String.raw`${ITEM}(?:(?:,? and |,? or |, )(?:${NOUN} )?${ITEM})*`

/** Devices named by letter: the noun, the list, maybe `onward` (`devices B and E`, `device D`). */
const NAMED = new RegExp(String.raw`\b(${NOUN}) (${ITEMS})( onward)?\b`, 'g')

/**
 * A text that opens by naming devices, as a whole subject: `On device A,`, `On devices B and C,`,
 * `On devices C onward in turn`, `Device B:`; a subject that goes on with ` and ` or ` or ` past
 * its letters (`On devices A and every other device`) is no subject this reads.
 */
const OPENING = new RegExp(
  String.raw`^(?:On ${NOUN} (${ITEMS})( onward)?(?!,? (?:and|or) )\b|(?:Device|Browser)s? (${ITEMS})( onward)?:)`,
)

/** One item of a list: the letters it names, low end first, and whether it was written as a range. */
interface Item {
  readonly from: string
  readonly to: string
  readonly range: boolean
}

/** A list's items (`K to C` is C to K, still a range when its ends are one letter: `D to D`). */
const itemsOf = (list: string): Item[] =>
  list
    .replaceAll(new RegExp(String.raw`(?:,? and |,? or |, )(?:${NOUN} )?`, 'g'), '|')
    .split('|')
    .map((item) => {
      const [first = '', last] = item.split(/ (?:to|through) /)
      const to = last ?? first

      return first <= to
        ? { from: first, to, range: last !== undefined }
        : { from: to, to: first, range: true }
    })

/** Of the devices `from` to `to`, the part inside the group `group`: `D to K`, `D`, or none. */
function rangeInside(from: string, to: string, group: string): string[] {
  const first = from > group ? from : group

  return to < first ? [] : [first === to ? to : `${first} to ${to}`]
}

/**
 * The devices of the group, at and after `group`, that a text names alone, once each, in order:
 * a letter (`device D`, `Device E:`, `browser E`, `devices E`, `devices E onward` past the group's
 * own letter) or the part of a range inside the group (`D to K` of `devices C to K`, of
 * `devices K to C`, read low end first, or of `devices C through K`). A list is read whole, every
 * join (`, `, ` and `, `, and `, ` or `) and every item of it judged (`devices B and E`,
 * `devices A and C to K`, `devices A and device E`); only `devices <group> onward` and an onward
 * phrase from before it name the group's devices together, a list's last letter included
 * (`devices A and D onward`), never a range (`devices D to D onward`) or a singular noun
 * (`device D onward`).
 */
export function namedAloneIn(text: string, group: string): string[] {
  const named = [...text.matchAll(NAMED)].flatMap(([, noun = '', list = '', onward]) => {
    const items = itemsOf(list)

    return items.flatMap(({ from, to, range }, index) => {
      if (range) {
        return rangeInside(from, to, group)
      }

      const together = noun.endsWith('s') && onward !== undefined && index === items.length - 1

      return (together ? from > group : from >= group) ? [from] : []
    })
  })

  return [...new Set(named)]
}

/**
 * The letters of `letters` (a cast's, a group by its letter) a text opens with, as its whole
 * subject (`OPENING`): `On device A` gives A, `Device B:` B, `On devices B and C` or `On browsers B
 * and C` B and C, `On devices A to C` A, B and C, `On devices C onward` C and every letter after
 * it, `On devices A and C onward` A, C and every letter after C. Undefined when the text opens
 * otherwise, or with a subject this does not read whole.
 */
export function devicesOpenedBy(text: string, letters: readonly string[]): string[] | undefined {
  const opening = OPENING.exec(text)
  const list = opening?.[1] ?? opening?.[3]

  if (list === undefined) {
    return undefined
  }

  const items = itemsOf(list)
  const last = items.at(-1)
  const onward = (opening?.[2] ?? opening?.[4]) !== undefined
  const from = onward && last !== undefined && !last.range ? last.to : undefined

  return letters.filter(
    (letter) =>
      items.some((item) => letter >= item.from && letter <= item.to) ||
      (from !== undefined && letter >= from),
  )
}
