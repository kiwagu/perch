/**
 * The size of a scenario's group (`D+`), computed from the one step that sizes it: the invariant's
 * count that step ends at, less the devices it counts before the group. The step lists the devices
 * its count covers after the count (`..., until the account is signed in on
 * [invariant:device-limit.limit] devices: A and C onward`): letters of the cast joined by `, ` and
 * ` and `, the last `<X> onward`, X at or before the group's letter, which counts the cast's letters
 * from X to before the group and the group itself. In a cast A, B, C, D+, `A and C onward` counts A
 * and C before the group, so the group holds the count less two: the number is written nowhere,
 * neither in the step nor in a test, and follows the contract's value. The check refuses a list it
 * cannot read, a step that lists none, and a size below one; an e2e test can take the size from
 * `groupSizeOf` in place of a count of its own.
 */

import { countClauseOf, groupOf, letterOf, sizingStepsOf } from './cast'
import type { Reference } from './references'

/** The devices a sizing step counts: the letters it lists alone, and the letter it counts onward from. */
export interface Counted {
  readonly letters: readonly string[]
  readonly onward: string | undefined
}

/** The invariants of the platform, by name, each with its values: what a count is read against. */
export type CountedInvariants = Readonly<
  Record<string, { readonly values?: Readonly<Record<string, unknown>> | undefined }>
>

/**
 * A list of counted devices, as it follows the colon: one space, then letters joined by `, ` and
 * ` and `, the last maybe `<X> onward`.
 */
const LIST = /^ (?:([A-Z](?:, [A-Z])*) and )?([A-Z])( onward)?$/

/**
 * The devices a list counts, as it follows the colon (` A and C onward`, ` A, B and D onward`,
 * ` C onward`), or undefined when the list is of no such form, a missing or doubled space after the
 * colon included. A list with no `onward` reads too, for the check to refuse.
 */
export function countedIn(list: string): Counted | undefined {
  const [, head, last, onward] = LIST.exec(list) ?? []

  if (last === undefined) {
    return undefined
  }

  const listed = [...(head?.split(', ') ?? []), last]

  return onward === undefined
    ? { letters: listed, onward: undefined }
    : { letters: listed.slice(0, -1), onward: last }
}

/** How the count reaches the group, said in a problem of the group `group`'s letter. */
const reachOf = (group: string): string =>
  `the count reaches the group as "<X> onward", X at or before ${group}`

/** Why a letter the list counts alone is wrong, if it is: inside the group, or not in the cast. */
function letterProblem(letter: string, group: string, cast: readonly string[]): string | undefined {
  if (letter >= group) {
    return `counts device ${letter} alone, inside the group ${group}+: ${reachOf(group)}`
  }

  return cast.includes(letter)
    ? undefined
    : `counts device ${letter}, which is no device of the cast`
}

/** Why the letter the list counts onward from is wrong, if it is. */
function onwardProblem(onward: string | undefined, group: string, cast: readonly string[]) {
  if (onward === undefined) {
    return `counts no "<X> onward", X at or before ${group}: the count says nothing of the group ${group}+`
  }

  if (onward > group) {
    return `counts devices ${onward} onward, inside the group ${group}+: ${reachOf(group)}`
  }

  return cast.includes(onward)
    ? undefined
    : `counts device ${onward}, which is no device of the cast`
}

/**
 * Why `counted` counts the devices of a cast wrongly, once each: a letter inside the group alone, a
 * letter no device of the cast, a letter counted twice (listed twice, or listed and counted by the
 * onward too), no `<X> onward`, or one from inside the group.
 */
function countedProblems(group: string, cast: readonly string[], counted: Counted): string[] {
  const seen = new Set<string>()
  const problems = counted.letters.flatMap((letter) => {
    const wrong =
      letterProblem(letter, group, cast) ??
      (seen.has(letter) || (counted.onward !== undefined && letter >= counted.onward)
        ? `counts device ${letter} twice`
        : undefined)

    seen.add(letter)

    return wrong === undefined ? [] : [wrong]
  })
  const onward = onwardProblem(counted.onward, group, cast)

  return [...new Set([...problems, ...(onward === undefined ? [] : [onward])])]
}

/** The devices counted before the group: the letters listed, and the cast's from the onward one. */
const countedBefore = (group: string, cast: readonly string[], counted: Counted): string[] =>
  [
    ...new Set([
      ...counted.letters,
      ...cast.filter((letter) => counted.onward !== undefined && letter >= counted.onward),
    ]),
  ]
    .filter((letter) => letter < group)
    .toSorted()

const devicesOf = (count: number): string => `${count} device${count === 1 ? '' : 's'}`

/**
 * What the sizing step `step` says of the group of `devices` at the count's value `value`: its
 * size, or why it gives none. A step that lists no devices after its count, a list that is no
 * list, a letter counted wrongly and a size below one are problems. A count that is no number
 * (`value` undefined) gives no size; the check of its reference reports it, and the list is still
 * judged here.
 */
export function sizingOf(
  devices: Readonly<Record<string, string>>,
  step: string,
  value: number | undefined,
): { size: number | undefined; problems: string[] } {
  const key = groupOf(devices)
  const clause = countClauseOf(step)

  if (key === undefined || clause === undefined) {
    return { size: undefined, problems: [] }
  }

  const group = letterOf(key)
  const cast = Object.keys(devices).map(letterOf)
  const counted = clause.list === undefined ? undefined : countedIn(clause.list)
  const form = `: " and letters of the cast joined by ", " and " and ", the last "<X> onward", X at or before ${group}`

  if (counted === undefined) {
    return {
      size: undefined,
      problems: [
        clause.list === undefined
          ? `ends its count with no list of the devices it counts: "${form}`
          : `ends its count with ":${clause.list}", no list of the devices it counts: "${form}`,
      ],
    }
  }

  const problems = countedProblems(group, cast, counted)

  if (problems.length > 0 || value === undefined) {
    return { size: undefined, problems }
  }

  const before = countedBefore(group, cast, counted)
  const size = value - before.length

  return size >= 1
    ? { size, problems: [] }
    : {
        size: undefined,
        problems: [
          `sizes the group ${key} to ${size} devices: ${clause.count.raw} is ${value}, less the ${devicesOf(before.length)} the step counts before the group (${before.join(', ')}); a group holds one device at least`,
        ],
      }
}

/** The number an invariant's count names, `[invariant:<name>.<value>]`, or undefined for none. */
export function countValueOf(
  count: Reference,
  invariants: CountedInvariants | undefined,
): number | undefined {
  const [name = '', value = '', ...more] = count.value.split('.')
  const values =
    more.length === 0 && invariants !== undefined && Object.hasOwn(invariants, name)
      ? invariants[name]?.values
      : undefined
  const found = values !== undefined && Object.hasOwn(values, value) ? values[value] : undefined

  return typeof found === 'number' ? found : undefined
}

/**
 * The size of a scenario's group at the contract's values: the one sizing step's count, less the
 * devices it counts before the group. Undefined when the cast has no group, no one step sizes it,
 * the step lists no devices, its count names no number, or the check refuses what it says.
 */
export function groupSizeOf(
  scenario: {
    readonly devices: Readonly<Record<string, string>>
    readonly steps: readonly string[]
  },
  invariants: CountedInvariants | undefined,
): number | undefined {
  const [index, ...others] = sizingStepsOf(scenario)
  const step = index === undefined || others.length > 0 ? undefined : scenario.steps[index]
  const clause = step === undefined ? undefined : countClauseOf(step)

  return step === undefined || clause === undefined
    ? undefined
    : sizingOf(scenario.devices, step, countValueOf(clause.count, invariants)).size
}
