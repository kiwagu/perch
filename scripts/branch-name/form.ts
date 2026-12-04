/**
 * The name of an area branch: `<kind>/<area>`, the kind of its work, then the area in lower-case
 * words joined by hyphens. A slice or sequence label, a card's label, a date and a name a tool
 * generated have no place in it: a landing's `Squashed-from:` trailer keeps the name in `main`'s
 * history for good. A name is in form when all of these hold:
 * - it is one kind and one area joined by one slash;
 * - the kind is a kind of work (`KINDS`);
 * - the area is lower-case words joined by hyphens, beginning with a letter;
 * - no word of the area is a bare number, unless a unit follows it (`30-days`, `UNITS`);
 * - no word is a number with one letter after it (`2b`, `129a`);
 * - no word is a card's label of this repository (`zm` and its number).
 * A word with a digit inside it (`e2e`, `i18n`) is a word. `main`, the contract trunk and the
 * experiments are no area's branches, and no name is asked of them.
 */

/** The kinds of work an area branch is named by. */
export const KINDS = [
  'feat',
  'feature',
  'fix',
  'chore',
  'docs',
  'refactor',
  'perf',
  'test',
  'build',
  'ci',
] as const

/** The units a number of the area may stand before, which make it a word (`30-days`). */
export const UNITS = [
  'day',
  'days',
  'hour',
  'hours',
  'minute',
  'minutes',
  'second',
  'seconds',
  'week',
  'weeks',
  'month',
  'months',
  'year',
  'years',
  'ms',
  'kb',
  'mb',
  'gb',
  'px',
  'percent',
] as const

/** The prefix of this repository's card labels (`ZM-<n>`), as a word of a branch's name writes it (`zm<n>`). */
const CARD_PREFIX = 'zm'

/** The branches that are no area's by their exact name: the landing branch and the contract trunk. */
const OWN_NAMES: readonly string[] = ['main', 'contract/trunk']

/** An experiment's branch, `experiment/<area>`, which never lands and is never pushed. */
const EXPERIMENT = 'experiment/'

/** An area: lower-case words of letters and digits joined by hyphens, beginning with a letter. */
const AREA = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/

/** A word that is a bare number. */
const NUMBER = /^[0-9]+$/

/** A word that is a number with one letter after it: a slice or a step of a sequence (`2b`). */
const SEQUENCE = /^[0-9]+[a-z]$/

/** A word that is a card's label (`zm<n>`). */
const CARD_LABEL = new RegExp(`^${CARD_PREFIX}[0-9]+$`)

/** The form an area branch's name takes, as a refusal names it. */
export const NAME_FORM = `<kind>/<area>: the kind of its work (${KINDS.join(', ')}), then the area in lower-case words joined by hyphens, beginning with a letter, with no slice or sequence label, no card's label, no date and no bare number unless its unit follows it (30-days); a word with a digit inside it (e2e, i18n) is a word`

/** What is wrong with `word` of an area, the word after it being `next`, or undefined when nothing is. */
function wordProblem(word: string, next: string | undefined): string | undefined {
  if (NUMBER.test(word)) {
    return next !== undefined && (UNITS as readonly string[]).includes(next)
      ? undefined
      : `\`${word}\` is a bare number: a number is a word only with its unit after it (30-days).`
  }

  if (SEQUENCE.test(word)) {
    return `\`${word}\` reads as a slice or sequence label.`
  }

  return CARD_LABEL.test(word) ? `\`${word}\` is a card's label.` : undefined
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

  if (!AREA.test(area)) {
    return `its area, \`${area}\`, is not lower-case words joined by hyphens, beginning with a letter.`
  }

  const words = area.split('-')

  for (const [index, word] of words.entries()) {
    const problem = wordProblem(word, words[index + 1])

    if (problem !== undefined) {
      return problem
    }
  }

  return undefined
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
