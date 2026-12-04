/**
 * How many devices a scenario's cast group (`D+`) holds, as the engine reads it at the contract's
 * values (`groupSizeOf`): the count of the one step that sizes it, less the devices that step
 * counts before the group. A test signs that many browsers in after the devices the cast names
 * alone, and writes no number of its own.
 */

import { fileURLToPath } from 'node:url'

import {
  type CountedInvariants,
  groupSizeOf,
  loadScenarios,
  loadScreens,
  type Scenario,
} from '@workspace/ui-contract'

/** The scenarios and the platform's invariants a group's size is read from. */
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
 * The size of the group of the scenario `id`, read from `source` (the repository's by default). A
 * scenario the source lacks, or whose group the engine sizes not, fails here, at setup.
 */
export function groupSizeIn(id: string, source: CastSource = repositorySource()): number {
  const scenario = source.scenarios.find((each) => each.id === id)

  if (scenario === undefined) {
    throw new Error(`no scenario ${id}`)
  }

  const size = groupSizeOf(scenario, source.invariants)

  if (size === undefined) {
    throw new Error(`the engine reads no size of the group of ${id}: run bun run contract:check`)
  }

  return size
}
