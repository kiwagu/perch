/**
 * How many browsers a scenario's sizing step signs in, as the engine reads it at the contract's
 * values: the step opens with `On devices <X> onward` (`onwardFrom`, as the engine's
 * `sizingStepsOf` requires), so it signs in every letter of the cast from X to before the group,
 * one browser each, and the group (`D+`) as many as the engine sizes it (`groupSizeOf`: the step's
 * count less the devices it counts before the group). A test signs that many browsers in for the
 * step, wherever the cast splits the group from the letters it names alone and however the rest of
 * the step's subject reads, and writes no number of its own.
 */

import { fileURLToPath } from 'node:url'

import {
  type CountedInvariants,
  groupOf,
  groupSizeOf,
  letterOf,
  loadScenarios,
  loadScreens,
  onwardFrom,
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
 * The number of browsers the sizing step of the scenario `id` signs in, read from `source` (the
 * repository's by default). A scenario the source lacks, or whose group the engine sizes not,
 * fails here, at setup.
 */
export function sizingBrowsersIn(id: string, source: CastSource = repositorySource()): number {
  const scenario = source.scenarios.find((each) => each.id === id)

  if (scenario === undefined) {
    throw new Error(`no scenario ${id} in tests/e2e/scenarios: run bun run contract:check`)
  }

  const size = groupSizeOf(scenario, source.invariants)
  const key = groupOf(scenario.devices)
  const [index] = sizingStepsOf(scenario)
  const from = index === undefined ? undefined : onwardFrom(scenario.steps[index] ?? '')

  if (size === undefined || key === undefined || from === undefined) {
    throw new Error(`the engine reads no size of the group of ${id}: run bun run contract:check`)
  }

  const group = letterOf(key)
  const before = Object.keys(scenario.devices)
    .map(letterOf)
    .filter((letter) => letter >= from && letter < group)

  return before.length + size
}
