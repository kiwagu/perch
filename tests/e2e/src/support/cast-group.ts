/**
 * How many browsers a scenario's sizing step signs in, as the engine reads the step's count: the
 * count (`[invariant:<name>.<value>]` at the contract's value) covers the devices its list names
 * (`: A and C onward`, `countedIn`), so the step signs in, in turn, every device the count covers
 * that the test has not signed in before it: the count, less the covered devices already signed
 * in. The count's list, the engine's fixed grammar the contract check holds, decides the number:
 * the opening that marks the step (`On devices <X> onward`) and where the cast splits the group from
 * the letters it names alone do not, and the test writes no number of its own. The list must also
 * cover exactly the devices the test signs in by letter (the ones before the step, the ones it
 * names in it), so that the browsers it opens are the devices the count names, not only as many.
 */

import { fileURLToPath } from 'node:url'

import {
  type CountedInvariants,
  countClauseOf,
  countedIn,
  countValueOf,
  groupSizeOf,
  loadScenarios,
  loadScreens,
  type Scenario,
  sizingStepsOf,
} from '@workspace/ui-contract'

/** The scenarios and the platform's invariants a sizing step is read from. */
export interface CastSource {
  readonly scenarios: readonly Scenario[]
  readonly invariants: CountedInvariants | undefined
}

const ROOT = fileURLToPath(new URL('../../../..', import.meta.url))

let repository: CastSource | undefined

/** The repository's scenarios and invariants, read once, when a test first asks. */
function repositorySource(): CastSource {
  if (repository === undefined) {
    const { screens } = loadScreens(ROOT)

    repository = {
      scenarios: loadScenarios(ROOT).scenarios,
      invariants: screens?.platform.invariants,
    }
  }

  return repository
}

/** The devices a test signs in by letter: those before the sizing step, and those it names in it. */
export interface SignedInByLetter {
  readonly before: readonly string[]
  readonly named: readonly string[]
}

/**
 * The number of browsers the sizing step of the scenario `id` signs in, once the test has signed
 * in the devices `test.before` before it, the ones of `test.named` included, read from `source`
 * (the repository's by default). Fails here, at setup: for a scenario the source lacks, a group the
 * engine sizes not, a device of `test.named` the count does not cover, and a letter the count lists
 * that the test signs in neither before the step nor by name in it.
 */
export function sizingBrowsersIn(
  id: string,
  test: SignedInByLetter,
  source: CastSource = repositorySource(),
): number {
  const scenario = source.scenarios.find((each) => each.id === id)

  if (scenario === undefined) {
    throw new Error(`no scenario ${id} in tests/e2e/scenarios: run bun run contract:check`)
  }

  const [index] = sizingStepsOf(scenario)
  const clause = index === undefined ? undefined : countClauseOf(scenario.steps[index] ?? '')
  const counted = clause?.list === undefined ? undefined : countedIn(clause.list)
  const value = clause === undefined ? undefined : countValueOf(clause.count, source.invariants)

  if (
    groupSizeOf(scenario, source.invariants) === undefined ||
    counted === undefined ||
    value === undefined
  ) {
    throw new Error(`the engine reads no size of the group of ${id}: run bun run contract:check`)
  }

  const { letters, onward } = counted
  const covered = (letter: string): boolean =>
    letters.includes(letter) || (onward !== undefined && letter >= onward)
  const uncovered = test.named.find((letter) => !covered(letter))
  const unknown = letters.find(
    (letter) => !test.before.includes(letter) && !test.named.includes(letter),
  )

  if (uncovered !== undefined) {
    throw new Error(
      `the count of ${id} does not cover device ${uncovered}, which the test signs in by name`,
    )
  }

  if (unknown !== undefined) {
    throw new Error(
      `the count of ${id} covers device ${unknown}, which the test neither signed in before the step nor signs in by name in it`,
    )
  }

  return value - [...new Set(test.before)].filter(covered).length
}
