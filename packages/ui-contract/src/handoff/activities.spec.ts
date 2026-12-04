import { describe, expect, it } from 'vitest'

import type { Contract } from '../check'
import { activityIn, activityStateIn, sampleContract } from '../check/contract.fixture'
import type { Scenario } from '../scenarios'

import { activityCoverage } from './activities'

function scenarioIn(contract: Contract): Scenario {
  const [scenario] = contract.scenarios

  if (scenario === undefined) {
    throw new Error('no scenario')
  }

  return scenario
}

/** The sample with its activity's `saved` state at `/other`, walked by a scenario of `steps`. */
function walking(where: string, steps: string[]): Contract {
  const contract = sampleContract()

  activityStateIn(contract, 'saved').meta.address.path = '/other'
  Object.assign(scenarioIn(contract), { where, steps })

  return contract
}

const walkedIn = (contract: Contract): number[] =>
  activityCoverage(contract).map(({ walked }) => walked)

/** The step that sizes a group `D+` of the first scenario, after its own steps, and its count. */
const SIZING = 'On devices C onward in turn, sign in, until [invariant:seat-limit.limit] are'

/** Gives the sample a count and its first scenario the one step that sizes its group. */
function sized(contract: Contract): void {
  contract.screens.platform.invariants = {
    'seat-limit': { rule: 'At most {limit} seats.', refuses: 'saved', values: { limit: 3 } },
  }
  scenarioIn(contract).steps.push(SIZING)
}

describe('activityCoverage', () => {
  it('counts per activity the scenarios that name it and its transitions, none walked outside a step', () => {
    expect(activityCoverage(sampleContract())).toEqual([
      { id: 'thing', scenarios: 1, transitions: 2, walked: 0 },
    ])
  })
  it('counts a transition walked when a step names its anchor and the route before it is the address of its state', () => {
    expect(
      walkedIn(
        walking('[/sample/$key]', [
          'Click [sample.save-button]',
          'Open [/other]',
          'Follow [sample.home-link]',
        ]),
      ),
    ).toEqual([2])
  })
  it('counts no walk of an anchor named while the most recent route addresses another state', () => {
    expect(
      walkedIn(
        walking('[/sample/$key]', [
          'Follow [sample.home-link]',
          'Open [/other]',
          'Click [sample.save-button]',
        ]),
      ),
    ).toEqual([0])
  })
  it('counts a step before any route against the initial state', () => {
    expect(walkedIn(walking('A member at the thing', ['Click [sample.save-button]']))).toEqual([1])
  })
  it('reads the references of a text in their order, a route before an anchor included', () => {
    expect(
      walkedIn(walking('[/sample/$key]', ['Open [/other] and follow [sample.home-link]'])),
    ).toEqual([1])
    expect(
      walkedIn(walking('[/sample/$key]', ['Open [/other] and click [sample.save-button]'])),
    ).toEqual([0])
  })
  it('moves a device to the path of the binding of a place named by its screen', () => {
    expect(
      walkedIn(walking('[/other]', ['Open [screen:sample] and click [sample.save-button]'])),
    ).toEqual([1])
    expect(
      walkedIn(walking('[screen:sample]', ['Open [/other] and click [sample.save-button]'])),
    ).toEqual([0])
  })
  it('walks the where, the steps and the expected results in the order of the file', () => {
    const contract = walking('[/sample/$key]', ['Follow [sample.home-link]'])

    scenarioIn(contract).expected = ['The page is on [/other]']

    expect(walkedIn(contract)).toEqual([0])
    expect(
      walkedIn({
        ...contract,
        scenarioLines: new Map([
          ['sample/base/thing', { where: 3, 'expected[0]': 6, 'steps[0]': 9 }],
        ]),
      }),
    ).toEqual([1])
  })
  it('keeps the address of each device apart, by the device a text opens with', () => {
    const contract = walking('[/other] on device A, and [/sample/$key] on device B', [
      'On device A, open [/other]',
      'On device B, wait for [/sample/$key]',
      'On device A, follow [sample.home-link]',
    ])

    scenarioIn(contract).devices = { A: 'member', B: 'member' }

    expect(walkedIn(contract)).toEqual([1])
  })
  it('gives a text that names no device to the device last named, A at first', () => {
    const contract = walking('[/sample/$key]', [
      'Device B: open [/other]',
      'On device A, wait',
      'Follow [sample.home-link]',
    ])
    const scenario = scenarioIn(contract)

    scenario.devices = { A: 'member', B: 'member' }

    expect(walkedIn(contract)).toEqual([0])

    scenario.steps.push('On device B, follow [sample.home-link]')

    expect(walkedIn(contract)).toEqual([1])
  })
  it('walks a group by its letter, and gives devices named together the place they move to', () => {
    const contract = walking('[/sample/$key] on device A', [
      'On device A, open [/sample/$key]',
      'On devices C onward in turn, open [/other]',
      'On devices D onward, follow [sample.home-link]',
    ])
    const scenario = scenarioIn(contract)

    scenario.devices = { A: 'member', C: 'member', 'D+': 'member' }
    sized(contract)

    expect(walkedIn(contract)).toEqual([1])

    scenario.steps = [
      'On devices C onward in turn, open [/other]',
      'On device A, click [sample.save-button]',
      SIZING,
    ]

    expect(walkedIn(contract)).toEqual([1])
  })
  it('walks a text for devices named together from the place each of them is at', () => {
    const contract = walking('[/sample/$key] on device A', [
      'On device C, open [/other]',
      'On devices C onward in turn, click [sample.save-button]',
      'On devices D onward, follow [sample.home-link]',
    ])
    const scenario = scenarioIn(contract)

    scenario.devices = { A: 'member', C: 'member', 'D+': 'member' }
    sized(contract)

    expect(walkedIn(contract)).toEqual([1])

    scenario.steps = [
      'On device C, open [/other]',
      'On devices C onward in turn, follow [sample.home-link]',
      'On devices D onward, click [sample.save-button]',
      SIZING,
    ]

    expect(walkedIn(contract)).toEqual([2])
  })
  it('keeps the devices named together for a text that names no device', () => {
    const contract = walking('[/sample/$key] on device A', [
      'On device C, open [/sample/$key]',
      'On devices D onward, open [/other]',
      'On devices C onward in turn, wait',
      'Follow [sample.home-link]',
    ])

    scenarioIn(contract).devices = { A: 'member', C: 'member', 'D+': 'member' }
    sized(contract)

    expect(walkedIn(contract)).toEqual([1])
  })
  it('gives a text that names devices by a list or a range to those devices alone', () => {
    const contract = walking('[/sample/$key] on device A', [
      'On devices D onward, open [/other]',
      'On devices B onward, wait',
      'On devices B and C, follow [sample.home-link]',
    ])
    const scenario = scenarioIn(contract)

    scenario.devices = { A: 'member', B: 'member', C: 'member', 'D+': 'member' }
    sized(contract)

    expect(walkedIn(contract)).toEqual([0])

    scenario.steps = [
      'On devices D onward, open [/other]',
      'On devices B onward, wait',
      'On devices A to C, wait',
      'Follow [sample.home-link]',
    ]
    sized(contract)

    expect(walkedIn(contract)).toEqual([0])

    scenario.steps = [
      'On devices D onward, open [/other]',
      'On devices A and C onward, follow [sample.home-link]',
    ]
    sized(contract)

    expect(walkedIn(contract)).toEqual([1])

    scenario.steps = [
      'On devices D onward, open [/other]',
      'On devices B onward, wait',
      'On browsers B and C, follow [sample.home-link]',
    ]
    sized(contract)

    expect(walkedIn(contract)).toEqual([0])
  })
  it('keeps the devices it spoke for when a text opens with a subject it cannot read whole', () => {
    const contract = walking('[/sample/$key] on device A', [
      'On devices D onward, open [/other]',
      'On devices A onward, wait',
      'On devices A and every other device, follow [sample.home-link]',
    ])

    scenarioIn(contract).devices = { A: 'member', B: 'member', C: 'member', 'D+': 'member' }
    sized(contract)

    expect(walkedIn(contract)).toEqual([1])

    scenarioIn(contract).steps = [
      'On devices D onward, open [/other]',
      'On devices C onward, wait',
      'On devices C onward and on device A, follow [sample.home-link]',
    ]
    sized(contract)

    expect(walkedIn(contract)).toEqual([1])
  })
  it('walks no device the cast lacks, nor one a sentence after the subject names', () => {
    const contract = walking('[/sample/$key] on device A', [
      'On devices D onward, open [/other]',
      'On device A, wait',
      'On devices B onward, follow [sample.home-link]',
    ])
    const scenario = scenarioIn(contract)

    scenario.devices = { A: 'member', C: 'member', 'D+': 'member' }
    sized(contract)

    expect(walkedIn(contract)).toEqual([0])

    scenario.devices = { A: 'member', B: 'member' }
    scenario.steps = [
      'On device B, open [/other]',
      "On device A, B's page stays open, open [/sample/$key]",
      'On device B, follow [sample.home-link]',
    ]

    expect(walkedIn(contract)).toEqual([1])

    scenario.devices = { A: 'member', B: 'member', C: 'member' }
    scenario.steps = [
      'On device B, open [/other]',
      'On device A, B and C stay signed in while A opens [/sample/$key]',
      'On device B, follow [sample.home-link]',
    ]

    expect(walkedIn(contract)).toEqual([1])
  })
  it('gives every text to the one device of a scenario that has one', () => {
    expect(
      walkedIn(
        walking('[/sample/$key]', ['On device B, open [/other]', 'Follow [sample.home-link]']),
      ),
    ).toEqual([1])
  })
  it('counts a route that addresses several states for each of them', () => {
    const contract = sampleContract()

    scenarioIn(contract).steps.push('Click [sample.save-button]', 'Follow [sample.home-link]')

    expect(walkedIn(contract)).toEqual([2])
  })
  it('counts no walk by a scenario that names another activity, or none', () => {
    const contract = sampleContract()
    const scenario = scenarioIn(contract)

    delete scenario.activity
    scenario.steps.push('Click [sample.save-button]')
    contract.activities.push({ ...structuredClone(activityIn(contract)), id: 'other' })

    expect(activityCoverage(contract)).toEqual([
      { id: 'thing', scenarios: 0, transitions: 2, walked: 0 },
      { id: 'other', scenarios: 0, transitions: 2, walked: 0 },
    ])
  })
})
