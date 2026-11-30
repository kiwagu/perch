/**
 * The name of an area branch: `<kind>/<area>`, the kind of its work, then the area in plain
 * lower-case words joined by hyphens. A slice or sequence label, a card number, a date and a name a
 * tool generated have no place in it: a landing's `Squashed-from:` trailer keeps the name in
 * `main`'s history for good. `main`, the contract trunk and the experiments are no area's
 * branches, and no name is asked of them.
 */

/** The kinds of work an area branch is named by. */
export const KINDS = ['feat', 'fix', 'chore', 'refactor', 'docs'] as const

/** The branches that are no area's by their exact name: the landing branch and the contract trunk. */
const OWN_NAMES: readonly string[] = ['main', 'contract/trunk']

/** An experiment's branch, `experiment/<area>`, which never lands and is never pushed. */
const EXPERIMENT = 'experiment/'

/** What a word of the area is made of. */
const CHARACTERS = /^[a-z0-9]+$/

/** A word of the area: it starts and ends with a letter, so `i18n` and `e2e` are words and `2b` is not. */
const WORD = /^[a-z](?:[a-z0-9]*[a-z])?$/

/** The form an area branch's name takes, as a refusal names it. */
export const NAME_FORM = `<kind>/<area>: the kind of its work (${KINDS.join(', ')}), then the area in plain lower-case words joined by hyphens, each starting and ending with a letter (i18n, e2e), with no slice or sequence label, no card number, no date and no generated name`

/** `words` in backticks, joined as a sentence reads them. */
function listed(words: readonly string[]): string {
  const quoted = words.map((word) => `\`${word}\``)

  return quoted.length === 1
    ? (quoted[0] ?? '')
    : `${quoted.slice(0, -1).join(', ')} and ${quoted.at(-1)}`
}

/** What is wrong with `branch` as an area branch's name, as a sentence, or undefined when nothing is. */
function problemOf(branch: string): string | undefined {
  const [kind, area, ...rest] = branch.split('/')

  if (kind === undefined || kind === '' || area === undefined || area === '' || rest.length > 0) {
    return 'it is not one kind and one area joined by one slash.'
  }

  if (!(KINDS as readonly string[]).includes(kind)) {
    return `\`${kind}\` is no kind of work: the kind is one of ${KINDS.join(', ')}.`
  }

  const words = area.split('-')

  if (!words.every((word) => CHARACTERS.test(word))) {
    return `its area, \`${area}\`, is not lower-case words joined by hyphens.`
  }

  const labels = words.filter((word) => !WORD.test(word))

  if (labels.length === 0) {
    return undefined
  }

  return `${listed(labels)} ${labels.length === 1 ? 'reads' : 'read'} as a slice or sequence label, a card number or a date.`
}

/**
 * Why `branch`, by its short name, is refused as an area branch's name, ending with the form it
 * should have; undefined when its name is in form or it is no area's branch (`main`, the contract
 * trunk, an experiment).
 */
export function nameRefusal(branch: string): string | undefined {
  if (OWN_NAMES.includes(branch) || branch.startsWith(EXPERIMENT)) {
    return undefined
  }

  const problem = problemOf(branch)

  return problem === undefined
    ? undefined
    : `${branch} is not an area branch's name: ${problem} An area branch is ${NAME_FORM}.`
}
