/**
 * How many browsers a scenario's sizing step signs in, as the engine reads the step's count: the
 * count (`[invariant:<name>.<value>]` at the contract's value) covers the devices its list names
 * (`: A and C onward`, `countedIn`), so the step signs in, in turn, every device the count covers
 * that the test has not signed in before it: the count, less the covered devices already signed
 * in. It reads only the count's list, the engine's fixed grammar the contract check holds, never
 * the step's wording or where the cast splits the group from the letters it names alone, and the
 * test writes no number of its own.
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

/**
 * The number of browsers the sizing step of the scenario `id` signs in, once the test has signed
 * in the devices `signedIn` (their letters) before it, read from `source` (the repository's by
 * default). A scenario the source lacks, or whose group the engine sizes not, fails here, at setup.
 */
export function sizingBrowsersIn(
  id: string,
  signedIn: readonly string[],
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

  return value - [...new Set(signedIn)].filter(covered).length
}
