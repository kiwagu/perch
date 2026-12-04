/**
 * The activities' side of the coverage: per activity, the scenarios that name it in their
 * `activity`, its transitions (one per branch of each `on`), and how many of them those
 * scenarios walk. A scenario is read in the order of its file, by the lines the loader keeps
 * (`where`, the steps and the expected results, each text's references left to right), with
 * an address per device: a text that opens by naming devices as its whole subject
 * (`devicesOpenedBy`: `On device X`, `Device X:`, `On devices B and C`, `On browsers A to C`)
 * speaks for each of them, each from its own address, `On devices X onward` for X and every device
 * after it, since a group's devices, its first included, are named only together; any other text
 * for the only device, or else for the devices the last opening named (`A` at first). A group
 * (`D+`) walks by its letter. A place moves its device to its address: a route to its path, a
 * screen named as a place to the path of its first binding (`screenPlaces`); an anchor named in a
 * step walks the transition on it from every state at its device's address, or from the initial
 * state while that device has named no place. A report, not a rule.
 */

import type { Contract } from '../check'
import { own, screenPlaces, textsOf } from '../check'
import type { Activity } from '../files'
import { type Lines, lineAt } from '../files'
import { devicesOpenedBy, letterOf, referencesIn, type Scenario } from '../scenarios'

export interface ActivityCoverage {
  id: string
  scenarios: number
  transitions: number
  walked: number
}

/** One branch of a transition: from `state` on `anchor` to `target`. */
export interface ActivityBranch {
  readonly state: string
  readonly anchor: string
  readonly target: string
}

/** Every branch of every transition of an activity, in the order of its file. */
export const branchesOf = ({ states }: Activity): ActivityBranch[] =>
  Object.entries(states).flatMap(([state, { on }]) =>
    Object.entries(on ?? {}).flatMap(([anchor, transitions]) =>
      (Array.isArray(transitions) ? transitions : [transitions]).map(({ target }) => ({
        state,
        anchor,
        target,
      })),
    ),
  )

/** The texts a scenario is walked by, in the order of its file when its lines are known. */
const textsInOrder = (scenario: Scenario, lines: Lines | undefined) =>
  textsOf(scenario)
    .filter(({ at }) => at[0] !== 'scenario')
    .toSorted((a, b) => (lineAt(lines, a.at) ?? 0) - (lineAt(lines, b.at) ?? 0))

/** The transitions a scenario walks in an activity, each as `<state> on <anchor>`. */
function walkedBy(
  activity: Activity,
  scenario: Scenario,
  lines: Lines | undefined,
  places: ReadonlyMap<string, string>,
): Set<string> {
  const walked = new Set<string>()
  const devices = Object.keys(scenario.devices).map(letterOf)
  /** The most recent place of each device, as its path. */
  const routes = new Map<string, string>()
  /**
   * The devices the last text that opened by naming devices speaks for (one, a list, a range or
   * all from one onward), which a text that names none speaks for too; `A` at first.
   */
  let walkers = [devices.includes('A') ? 'A' : (devices[0] ?? '')]

  for (const { text, at } of textsInOrder(scenario, lines)) {
    const opened = devices.length > 1 ? (devicesOpenedBy(text, devices) ?? []) : []

    if (opened.length > 0) {
      walkers = opened
    }

    for (const { kind, value } of referencesIn(text).references) {
      const place = kind === 'route' ? value : kind === 'screen' ? places.get(value) : undefined

      for (const walker of walkers) {
        const route = routes.get(walker)

        if (place !== undefined) {
          routes.set(walker, place)
        } else if (kind === 'anchor' && at[0] === 'steps') {
          for (const [name, state] of Object.entries(activity.states)) {
            const here =
              route === undefined ? name === activity.initial : state.meta.address.path === route

            if (here && own(state.on ?? {}, value) !== undefined) {
              walked.add(`${name} on ${value}`)
            }
          }
        }
      }
    }
  }

  return walked
}

export function activityCoverage({
  activities,
  scenarios,
  scenarioLines,
  screens,
}: Contract): ActivityCoverage[] {
  const places = screenPlaces(screens)

  return activities.map((activity) => {
    const naming = scenarios.filter((scenario) => scenario.activity === activity.id)
    const walked = new Set(
      naming.flatMap((scenario) => [
        ...walkedBy(activity, scenario, scenarioLines.get(scenario.id), places),
      ]),
    )
    const branches = branchesOf(activity)

    return {
      id: activity.id,
      scenarios: naming.length,
      transitions: branches.length,
      walked: branches.filter(({ state, anchor }) => walked.has(`${state} on ${anchor}`)).length,
    }
  })
}
