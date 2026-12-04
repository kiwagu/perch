/**
 * How a scenario's text names devices by letter: a noun (`device`, `devices`, `browser`,
 * `browsers`), then a list of items, each a letter (`D`) or a range (`C to K`, `C through K`, read
 * low end first), joined by `, `, ` and `, `, and `, ` or ` and `, or `, an item after a join maybe
 * with a noun of its own (`A and devices D onward`), and any item maybe followed by `onward`. The
 * list is read left to right and never goes back: each item keeps the noun nearest before it and
 * its own `onward`, and a join is read only when an item follows it, so `devices A and every other
 * device` names A and ends there. Two readers share it: the check's, which devices of a group a
 * text names alone (`namedAloneIn`), and the coverage walk's, which devices a text opens with as
 * its whole subject (`devicesOpenedBy`).
 */

/** One device, or one range of devices, a list names. */
interface Item {
  /** The letters it names, low end first. */
  readonly from: string
  readonly to: string
  /** Written as a range (`D to D` included), never as one letter. */
  readonly range: boolean
  /** The noun nearest before it is plural (`devices`, `browsers`). */
  readonly plural: boolean
  /** Followed by `onward`. */
  readonly onward: boolean
}

/** A noun at a position, its plural `s` captured. */
const NOUN = /(?:[Dd]evice|[Bb]rowser)(s?) /y

/**
 * An item at a position: a letter, or a range of two (`C to K`, `C through K`, `C–K`, `C—K`,
 * `C-K`, `C – K`), each a word of its own, which punctuation may end (`D-specific`, `D--`, `E's`,
 * `F:`) but no letter or digit (`D1`).
 */
const ITEM = /([A-Z])(?:(?: (?:to|through) | ?[–—-] ?)([A-Z]))?(?!\w)/y

/** `onward` at a position, as a word. */
const ONWARD = / onward(?!\w)/y

/** A join at a position: a comma alone (captured), or ` and ` or ` or `, maybe after a comma. */
const JOIN = /,? and |,? or |(, )/y

/** A subject that goes on past its list, at a position: ` and `, ` or `, maybe after a comma. */
const GOES_ON = /,? (?:and|or) /y

/** A noun anywhere in a text, where a list may start. */
const NOUNS = /\b(?:[Dd]evice|[Bb]rowser)(s?) /g

/** An opening that is a step's subject: `On device A`, `On browsers B and C`. */
const ON = /^On (?:[Dd]evice|[Bb]rowser)(s?) /

/** An opening that heads a text with a colon: `Device B:`, `Devices B and C:`. */
const HEADED = /^(?:Device|Browser)(s?) /

/** The match of the sticky `pattern` at `index` of `text`, and where it ends, or undefined. */
function matchAt(
  pattern: RegExp,
  text: string,
  index: number,
): { groups: RegExpExecArray; end: number } | undefined {
  pattern.lastIndex = index

  const groups = pattern.exec(text)

  return groups === null ? undefined : { groups, end: pattern.lastIndex }
}

/** The item a match of `ITEM` names, with its noun's number and its `onward`. */
function itemOf(groups: RegExpExecArray, plural: boolean, onward: boolean): Item {
  const [, first = '', last] = groups
  const to = last ?? first

  return {
    from: first <= to ? first : to,
    to: first <= to ? to : first,
    range: last !== undefined,
    plural,
    onward,
  }
}

/** A list read: its items, where each ends, and whether each join after one is a comma alone. */
interface List {
  readonly items: Item[]
  readonly ends: number[]
  /** Per join, whether it is a comma alone (no ` and ` or ` or `). */
  readonly commas: boolean[]
  /** Per join, whether the item after it brings a noun of its own (`and device C`). */
  readonly nouns: boolean[]
}

/**
 * The list of devices that starts at `index` of `text`, right after a noun (plural when `plural`):
 * its items, where each ends (its `onward` included), and the joins between them. None when no
 * item stands at `index`.
 */
function listAt(text: string, index: number, plural: boolean): List | undefined {
  const list: List = { items: [], ends: [], commas: [], nouns: [] }
  let isPlural = plural
  let item = matchAt(ITEM, text, index)

  while (item !== undefined) {
    const onward = matchAt(ONWARD, text, item.end)
    const end = onward?.end ?? item.end

    list.items.push(itemOf(item.groups, isPlural, onward !== undefined))
    list.ends.push(end)

    const join = matchAt(JOIN, text, end)
    const noun = join === undefined ? undefined : matchAt(NOUN, text, join.end)
    const next = join === undefined ? undefined : matchAt(ITEM, text, noun?.end ?? join.end)

    if (next !== undefined) {
      list.commas.push(join?.groups[1] !== undefined)
      list.nouns.push(noun !== undefined)
    }

    isPlural = noun === undefined ? isPlural : noun.groups[1] === 's'
    item = next
  }

  return list.items.length === 0 ? undefined : list
}

/**
 * The part of a list that is a step's subject, cut at the first join that ends the subject's clause
 * instead: after a singular noun, any join whose item brings no noun of its own (`On device A, B
 * and C remain ...` is A, `On device A and device C` both); and a comma alone that comes after a
 * ` and ` or ` or `, or that none follows, since a list's commas come before its one conjunction
 * (`On devices A, B and C` is one list, `On devices A and B, C remains ...` is A and B,
 * `On device A, B's session ...` is A).
 */
function subjectOf(list: List): { items: Item[]; end: number } {
  const conjunctions = list.commas.flatMap((comma, index) => (comma ? [] : [index]))
  const ends = (index: number): boolean =>
    (!list.nouns[index] && list.items[index]?.plural !== true) ||
    (list.commas[index] === true &&
      (conjunctions.some((at) => at < index) || !conjunctions.some((at) => at > index)))
  const cut = list.commas.findIndex((_, index) => ends(index))
  const count = cut === -1 ? list.items.length : cut + 1

  return { items: list.items.slice(0, count), end: list.ends[count - 1] ?? 0 }
}

/** Of the devices `from` to `to`, the part inside the group `group`: `D to K`, `D`, or none. */
function rangeInside(from: string, to: string, group: string): string[] {
  const first = from > group ? from : group

  return to < first ? [] : [first === to ? to : `${first} to ${to}`]
}

/**
 * What of the group `group` an item names alone: the part of a range inside the group, or a
 * letter at or after the group's; a letter after a plural noun and followed by `onward` names the
 * group together, so only one past the group's own letter is alone.
 */
const aloneIn = ({ from, to, range, plural, onward }: Item, group: string): string[] => {
  if (range) {
    return rangeInside(from, to, group)
  }

  return (plural && onward ? from > group : from >= group) ? [from] : []
}

/**
 * The devices of the group, at and after `group`, that a text names alone, once each, in order:
 * a letter (`device D`, `Device E:`, `browser E`, `devices E`, `devices E onward` past the group's
 * own letter, `device D onward`, `device D-specific`) or the part of a range inside the group
 * (`D to K` of `devices C to K`, of `devices K to C` or of `devices C through K`; `D` of
 * `devices D to D onward`, a range that `onward` never makes together). A
 * list is read whole, each item judged by its own noun (`devices B and E`, `devices A, B, or E`,
 * `devices A and C to K`, `device A and devices D onward`); only `devices <group> onward` and an
 * onward phrase from before it name the group's devices together.
 */
export function namedAloneIn(text: string, group: string): string[] {
  const named: string[] = []
  let read = 0

  for (const noun of text.matchAll(NOUNS)) {
    const start = noun.index + noun[0].length
    const list = noun.index < read ? undefined : listAt(text, start, noun[1] === 's')

    if (list !== undefined) {
      read = list.ends.at(-1) ?? read
      named.push(...list.items.flatMap((item) => aloneIn(item, group)))
    }
  }

  return [...new Set(named)]
}

/**
 * The letters of `letters` (a cast's, a group by its letter) a text opens with as its whole
 * subject: `On device A` gives A, `Device B:` B, `On devices B and C` or `On browsers B and C` B
 * and C, `On devices A to C` A, B and C, `On devices C onward` C and every letter after it,
 * `On devices A and C onward` A, C and every letter after C, an onward from a letter the cast
 * lacks none. A step's subject ends where its clause does (`subjectOf`: `On device A, B and C
 * remain ...` is A); a heading's list runs to its colon (`Devices A, B:`). Undefined when the text
 * opens otherwise, or with a subject that goes on past
 * what this reads (`On devices A and every other device`, `On devices C onward and on device A`),
 * or with a heading that is no subject (`Device B is signed out:`).
 */
export function devicesOpenedBy(text: string, letters: readonly string[]): string[] | undefined {
  const on = ON.exec(text)
  const opening = on ?? HEADED.exec(text)
  const list = opening === null ? undefined : listAt(text, opening[0].length, opening[1] === 's')

  if (list === undefined) {
    return undefined
  }

  // A heading's list runs to its colon; a step's subject ends where its clause does.
  const subject = on === null ? { items: list.items, end: list.ends.at(-1) ?? 0 } : subjectOf(list)
  const whole =
    on === null ? text[subject.end] === ':' : matchAt(GOES_ON, text, subject.end) === undefined
  /** An onward counts from a letter of the cast only (`On devices B onward` with no B is none). */
  const onwardFrom = (item: Item, letter: string): boolean =>
    item.onward && !item.range && letters.includes(item.from) && letter >= item.from

  return whole
    ? letters.filter((letter) =>
        subject.items.some(
          (item) => (letter >= item.from && letter <= item.to) || onwardFrom(item, letter),
        ),
      )
    : undefined
}
