import { describe, expect, it } from 'vitest'

import { formatProblem } from '../files'
import { fixtureContract } from '../manifest/manifest.fixture'
import type { Scenario } from '../scenarios'

import type { Contract } from './contract'
import { sampleContract, screenIn } from './contract.fixture'
import { scenariosProblems } from './scenarios'

const printed = (contract = sampleContract()): string[] =>
  scenariosProblems(contract).map(formatProblem)

/** The file of the sample's first scenario, as a problem names it. */
const FILE = 'tests/e2e/scenarios/sample/base/thing.md'

/** The problem of a group, at the letter `group`, that no step sizes. */
const unsizedOf = (group: string): string =>
  `${FILE}:1: devices["${group}+"]: the group ${group}+ is sized by one step that opens with "On devices <X> onward", X at or before ${group}, and ends at an invariant's count and the devices it counts: , until <words> [invariant:<name>.<value>] <words>: <letters> and <X> onward`

/** The sample with a further binding of its screen, at `/sample/$key/edit`, beside its first. */
function withFurtherBinding(): Contract {
  const contract = sampleContract()
  const sample = screenIn(contract, 'sample')
  const [first] = sample.bindings

  if (first === undefined) {
    throw new Error('the sample screen has a binding')
  }

  sample.bindings = [first, { ...first, path: '/sample/$key/edit' }]

  return contract
}

function firstScenario(contract: ReturnType<typeof sampleContract>): Scenario {
  const [scenario] = contract.scenarios

  if (scenario === undefined) {
    throw new Error('no scenario')
  }

  return scenario
}

describe('scenariosProblems', () => {
  it('finds nothing in a consistent contract', () => {
    expect(printed()).toEqual([])
  })
  it('wants every bracket reference to resolve', () => {
    const contract = sampleContract()
    const scenario = firstScenario(contract)

    scenario.where = '[/elsewhere]'
    scenario.scenario = 'A member sees [sample.gone-button] and [sample.page.confirm-button]'
    scenario.steps = ['Wait for [state:busy]', 'Choose [value:c] or [value:kx]', 'Click [Save]']
    scenario.expected = ['It shows [code:lost]']

    expect(printed(contract)).toEqual([
      'tests/e2e/scenarios/sample/base/thing.md:1: where: [/elsewhere] names a place by its path, and no binding has it: write the [screen:<id>] of the screen meant',
      'tests/e2e/scenarios/sample/base/thing.md:1: scenario: [sample.gone-button] is not a declared anchor',
      'tests/e2e/scenarios/sample/base/thing.md:1: scenario: [sample.page.confirm-button] is not a declared anchor',
      'tests/e2e/scenarios/sample/base/thing.md:1: steps[0]: [state:busy] is not a state of the vocabulary',
      'tests/e2e/scenarios/sample/base/thing.md:1: steps[1]: [value:c] is not a choice value of the vocabulary',
      'tests/e2e/scenarios/sample/base/thing.md:1: steps[1]: [value:kx] is not a choice value of the vocabulary',
      'tests/e2e/scenarios/sample/base/thing.md:1: steps[2]: not an anchor, a screen, a route, a code, a state, a value, a mail, a notice or an invariant\'s count: "Save"',
      'tests/e2e/scenarios/sample/base/thing.md:1: expected[0]: [code:lost] is not a code of the vocabulary',
    ])
  })
  it('resolves a toast code the loader derived, which the vocabulary lists by its rule row', () => {
    const contract = sampleContract()

    firstScenario(contract).expected = ['It shows [code:thing-created]']

    expect(printed(contract)).toEqual([
      'tests/e2e/scenarios/sample/base/thing.md:1: expected[0]: [code:thing-created] is not a code of the vocabulary',
    ])

    contract.screens.toasts = [
      { anchor: 'sample.save-button', code: 'thing-created', action: 'thing.createThing' },
    ]

    expect(printed(contract)).toEqual([])
  })
  it('names a visibility-button and its values, show and hide, once an input renders one', () => {
    const contract = sampleContract()

    firstScenario(contract).steps = [
      'Click [sample.title-input.visibility-button] while it carries [value:show]',
      'Then it carries [value:hide]',
    ]

    expect(printed(contract)).toEqual([
      'tests/e2e/scenarios/sample/base/thing.md:1: steps[0]: [sample.title-input.visibility-button] is not a declared anchor',
      'tests/e2e/scenarios/sample/base/thing.md:1: steps[0]: [value:show] is not a choice value of the vocabulary',
      'tests/e2e/scenarios/sample/base/thing.md:1: steps[1]: [value:hide] is not a choice value of the vocabulary',
    ])

    Object.assign(screenIn(contract, 'sample').anchors['sample.title-input'] ?? {}, {
      derived: ['visibility-button'],
    })

    expect(printed(contract)).toEqual([])
  })
  it('resolves a mail by the platform action that declares it', () => {
    const contract = sampleContract()
    const scenario = firstScenario(contract)

    Object.assign(contract.screens.platform.actions, {
      'invite.send': {
        description: 'Sends an invitation.',
        params: { email: { type: 'string', description: 'The address.' } },
        result: 'a mail is on its way',
        codes: ['failed'],
        mail: { to: 'email', language: 'account', link: { screen: 'sample', search: 'tab' } },
      },
    })
    scenario.steps = [
      'Open the link of [mail:invite.send]',
      'And of [mail:sign-out]',
      'And of [mail:gone]',
    ]

    expect(printed(contract)).toEqual([
      'tests/e2e/scenarios/sample/base/thing.md:1: steps[1]: [mail:sign-out] names no platform action that sends a mail',
      'tests/e2e/scenarios/sample/base/thing.md:1: steps[2]: [mail:gone] names no platform action that sends a mail',
    ])
  })
  it('resolves a notice by the platform action that declares it and its name', () => {
    const contract = sampleContract()
    const scenario = firstScenario(contract)

    Object.assign(contract.screens.platform.actions, {
      'password.change': {
        description: 'Changes the password.',
        params: {},
        result: 'the password is changed',
        codes: ['failed'],
        notices: [{ name: 'password-changed', to: 'account', language: 'account' }],
      },
    })
    scenario.steps = [
      'Read [notice:password.change.password-changed]',
      'And [notice:password.change.email-changed]',
      'And [notice:gone.password-changed]',
      'And [notice:sign-out.password-changed]',
      'And [notice:password-changed]',
    ]

    expect(printed(contract)).toEqual([
      'tests/e2e/scenarios/sample/base/thing.md:1: steps[1]: [notice:password.change.email-changed] names no notice "email-changed" of "password.change"',
      'tests/e2e/scenarios/sample/base/thing.md:1: steps[2]: [notice:gone.password-changed] names no platform action "gone"',
      'tests/e2e/scenarios/sample/base/thing.md:1: steps[3]: [notice:sign-out.password-changed] names no notice "password-changed" of "sign-out"',
      'tests/e2e/scenarios/sample/base/thing.md:1: steps[4]: [notice:password-changed] is not <action>.<name>',
    ])
  })
  it('wants every device to act as a role of the contract', () => {
    const contract = sampleContract()

    firstScenario(contract).devices = { A: 'member', B: 'visitor' }

    expect(printed(contract)).toEqual([
      'tests/e2e/scenarios/sample/base/thing.md:1: devices.B: "visitor" is not a role of the contract',
    ])
  })
  it('wants the activity a scenario names to be one of contract/domain/activities', () => {
    const contract = sampleContract()

    firstScenario(contract).activity = 'gone'

    expect(printed(contract)).toEqual([
      'tests/e2e/scenarios/sample/base/thing.md:1: activity: "gone" is not an activity of contract/domain/activities',
    ])
  })
  it('reports each problem at the line of its field in the file, the deepest the file holds', () => {
    const contract = fixtureContract()
    const scenario = firstScenario(contract)

    scenario.activity = 'gone'
    scenario.devices = { A: 'member', B: 'visitor' }
    scenario.expected = ['[sample.save-button] saves with [code:saved]', 'It shows [code:lost]']

    expect(printed(contract)).toEqual([
      'tests/e2e/scenarios/sample/base/thing.md:4: activity: "gone" is not an activity of contract/domain/activities',
      'tests/e2e/scenarios/sample/base/thing.md:5: devices.B: "visitor" is not a role of the contract',
      'tests/e2e/scenarios/sample/base/thing.md:12: where: [/sample] names a place by its path, and no binding has it: write the [screen:<id>] of the screen meant',
      'tests/e2e/scenarios/sample/base/thing.md:17: steps[0]: [/sample] names a place by its path, and no binding has it: write the [screen:<id>] of the screen meant',
      'tests/e2e/scenarios/sample/base/thing.md:20: expected[1]: [code:lost] is not a code of the vocabulary',
    ])
  })
  it('pairs a code, a state or a value with the anchor named last before it in the text', () => {
    const contract = sampleContract()

    firstScenario(contract).expected = [
      '[sample.save-button] carries [code:devices-read-failed]',
      '[app-shell.status] reaches [state:current]',
      '[sample.mode-select] shows [value:k12]',
      '[app-shell.status] reaches [state:ready] and [sample.save-button] carries [code:saved]',
      '[sample.save-button] carries [code:saved] and [app-shell.status] is in [state:loading]',
    ]

    expect(printed(contract)).toEqual([
      'tests/e2e/scenarios/sample/base/thing.md:1: expected[0]: sample.save-button never carries code devices-read-failed',
      'tests/e2e/scenarios/sample/base/thing.md:1: expected[1]: app-shell.status never carries state current',
      'tests/e2e/scenarios/sample/base/thing.md:1: expected[2]: sample.mode-select never carries value k12',
      'tests/e2e/scenarios/sample/base/thing.md:1: expected[4]: app-shell.status never carries state loading',
    ])
  })
  it('pairs in every text: the where, the scenario sentence and each step', () => {
    const contract = sampleContract()
    const scenario = firstScenario(contract)

    scenario.where = '[screen:sample] with [sample.list] in [state:current]'
    scenario.scenario = 'A member sees [sample.thing-item] in [state:loading]'
    scenario.steps = ['Wait for [app-shell.status] to reach [state:empty]']

    expect(printed(contract)).toEqual([
      'tests/e2e/scenarios/sample/base/thing.md:1: where: sample.list never carries state current',
      'tests/e2e/scenarios/sample/base/thing.md:1: scenario: sample.thing-item never carries state loading',
      'tests/e2e/scenarios/sample/base/thing.md:1: steps[0]: app-shell.status never carries state empty',
    ])
  })
  it('holds a code, a state or a value with no anchor before it to the contract alone', () => {
    const contract = sampleContract()

    firstScenario(contract).steps = [
      'It shows [code:devices-read-failed] on [sample.save-button]',
      'Choose [value:k12] in [sample.mode-select]',
    ]

    expect(printed(contract)).toEqual([])
  })
  it("resolves an invariant's count, and refuses an unknown invariant or value and a duration", () => {
    const contract = sampleContract()

    contract.screens.platform.invariants = {
      'seat-limit': {
        rule: 'At most {limit} seats within {window}.',
        refuses: 'saved',
        values: { limit: 3, window: { minutes: 15 } },
      },
    }
    firstScenario(contract).steps = [
      'Sign in until [invariant:seat-limit.limit] seats are taken',
      'Wait [invariant:seat-limit.window], then [invariant:gone.limit] and [invariant:seat-limit.size]',
      'And [invariant:seat-limit.limit.extra], [invariant:seat-limit]',
    ]

    expect(printed(contract)).toEqual([
      "tests/e2e/scenarios/sample/base/thing.md:1: steps[1]: [invariant:seat-limit.window] is a duration: a scenario names an invariant's count",
      'tests/e2e/scenarios/sample/base/thing.md:1: steps[1]: [invariant:gone.limit] names no invariant of the platform',
      'tests/e2e/scenarios/sample/base/thing.md:1: steps[1]: [invariant:seat-limit.size] names no value of the invariant seat-limit',
      'tests/e2e/scenarios/sample/base/thing.md:1: steps[2]: [invariant:seat-limit.limit.extra] is not <name>.<value>',
      'tests/e2e/scenarios/sample/base/thing.md:1: steps[2]: [invariant:seat-limit] is not <name>.<value>',
    ])
  })
  it("wants a group of devices sized by a step that names an invariant's count", () => {
    const contract = sampleContract()
    const scenario = firstScenario(contract)

    contract.screens.platform.invariants = {
      'seat-limit': { rule: 'At most {limit} seats.', refuses: 'saved', values: { limit: 3 } },
    }
    scenario.devices = { A: 'member', 'B+': 'member' }
    const unsized = unsizedOf('B')

    expect(printed(contract)).toEqual([unsized])

    scenario.steps = [
      'On devices B onward in turn, sign in, until [invariant:seat-limit.limit] are: A and B onward',
    ]

    expect(printed(contract)).toEqual([])

    scenario.steps = [
      'On devices A onward in turn, sign in, until [invariant:seat-limit.limit] are: A onward',
    ]

    expect(printed(contract)).toEqual([])
  })
  it('sizes the group by the step that names its devices together, never by a count elsewhere', () => {
    const contract = sampleContract()
    const scenario = firstScenario(contract)

    contract.screens.platform.invariants = {
      'seat-limit': { rule: 'At most {limit} seats.', refuses: 'saved', values: { limit: 3 } },
    }
    scenario.devices = { A: 'member', 'C+': 'member' }
    scenario.steps = [
      'On devices C onward in turn, sign in',
      'On device A, see [invariant:seat-limit.limit] seats',
    ]
    const unsized = unsizedOf('C')

    expect(printed(contract)).toEqual([unsized])

    scenario.steps = [
      'On devices B onward in turn, sign in, until [invariant:seat-limit.limit] are',
    ]

    expect(printed(contract)).toEqual([unsized])

    scenario.steps = [
      'On devices C onward in turn, see [invariant:seat-limit.limit] seats, sign in',
    ]

    expect(printed(contract)).toEqual([unsized])

    scenario.steps = ['Then on devices C onward, sign in until [invariant:seat-limit.limit] are']

    expect(printed(contract)).toEqual([unsized])
  })
  it('wants one step to size the group, by one count', () => {
    const contract = sampleContract()
    const scenario = firstScenario(contract)

    contract.screens.platform.invariants = {
      'seat-limit': {
        rule: 'At most {limit} seats.',
        refuses: 'saved',
        values: { limit: 3, spare: 1 },
      },
    }
    scenario.devices = { A: 'member', 'C+': 'member' }
    scenario.steps = [
      'On devices C onward in turn, sign in, until [invariant:seat-limit.limit] are',
      'On devices A onward in turn, sign out, until [invariant:seat-limit.spare] are',
    ]

    expect(printed(contract)).toEqual([
      `${FILE}:1: devices["C+"]: the group C+ is sized by one step, and steps[0] and steps[1] both size it`,
    ])

    scenario.steps = [
      'On devices C onward in turn, sign in until [invariant:seat-limit.limit] or [invariant:seat-limit.spare] are',
    ]

    expect(printed(contract)).toEqual([unsizedOf('C')])

    scenario.steps = [
      'On devices C onward in turn, wait until [sample.save-button] carries [code:saved], then see [invariant:seat-limit.limit] seats',
    ]

    expect(printed(contract)).toEqual([unsizedOf('C')])

    for (const step of [
      'On devices C onward in turn, wait until the account syncs, then see [invariant:seat-limit.limit] seats',
      'On devices C onward in turn, wait until the account syncs then see [invariant:seat-limit.limit] seats',
      'On devices C onward in turn, sign in until [invariant:seat-limit.limit] are, then wait',
      'On devices C onward in turn, sign in until [invariant:seat-limit.limit] are then wait',
      'On devices C onward in turn, sign in until [invariant:seat-limit.limit] are',
      'On devices C onward in turn, wait until the account syncs and check that the limit is [invariant:seat-limit.limit] seats',
      'On devices C onward in turn, wait, until the account syncs and check that the limit is [invariant:seat-limit.limit] seats',
      'On devices C onward in turn, wait, until the account syncs or the limit is [invariant:seat-limit.limit] seats',
    ]) {
      scenario.steps = [step]

      expect(printed(contract)).toEqual([unsizedOf('C')])
    }
  })
  it("names the group's devices only together, its first one included", () => {
    const contract = sampleContract()
    const scenario = firstScenario(contract)

    contract.screens.platform.invariants = {
      'seat-limit': { rule: 'At most {limit} seats.', refuses: 'saved', values: { limit: 3 } },
    }
    scenario.devices = { A: 'member', 'C+': 'member' }
    scenario.steps = [
      'On devices C onward in turn, sign in, until [invariant:seat-limit.limit] are: A and C onward',
      'On device E, open the page; device C and device A wait',
      'On devices D onward, close it',
      'Take browser G offline',
    ]
    scenario.expected = ["Device F's page is closed"]

    const alone = (at: string, letter: string): string =>
      `${FILE}:1: ${at}: names device ${letter} alone, inside the group C+: its devices are named only together, as "devices C onward"`

    expect(printed(contract)).toEqual([
      alone('steps[1]', 'E'),
      alone('steps[1]', 'C'),
      alone('steps[2]', 'D'),
      alone('steps[3]', 'G'),
      alone('expected[0]', 'F'),
    ])
  })
  it('sizes the group at the contract value by the devices its step counts, one device at least', () => {
    const contract = sampleContract()
    const scenario = firstScenario(contract)
    const counting = (limit: number): void => {
      contract.screens.platform.invariants = {
        'seat-limit': { rule: 'At most {limit} seats.', refuses: 'saved', values: { limit } },
      }
    }
    const sizing = (list: string): string =>
      `On devices C onward in turn, sign in, until [invariant:seat-limit.limit] are${list}`

    counting(3)
    scenario.devices = { A: 'member', C: 'member', 'D+': 'member' }
    scenario.steps = [sizing(': A and C onward')]

    expect(printed(contract)).toEqual([])

    counting(2)

    expect(printed(contract)).toEqual([
      `${FILE}:1: steps[0]: sizes the group D+ to 0 devices: [invariant:seat-limit.limit] is 2, less the 2 devices the step counts before the group (A, C); a group holds one device at least`,
    ])

    counting(3)
    scenario.steps = [sizing(': A and C')]

    expect(printed(contract)).toEqual([
      `${FILE}:1: steps[0]: counts no "<X> onward", X at or before D: the count says nothing of the group D+`,
    ])

    scenario.steps = [sizing(': every other device')]

    expect(printed(contract)).toEqual([
      `${FILE}:1: steps[0]: ends its count with ": every other device", no list of the devices it counts: ": " and letters of the cast joined by ", " and " and ", the last "<X> onward", X at or before D`,
    ])

    scenario.steps = [sizing(': [screen:sample]')]

    expect(printed(contract)).toEqual([
      `${FILE}:1: steps[0]: ends its count with ": [screen:sample]", no list of the devices it counts: ": " and letters of the cast joined by ", " and " and ", the last "<X> onward", X at or before D`,
    ])

    scenario.steps = [sizing(': A and C onward'), sizing(': [screen:sample]')]

    expect(printed(contract)).toEqual([
      `${FILE}:1: devices["D+"]: the group D+ is sized by one step, and steps[0] and steps[1] both size it`,
    ])

    scenario.steps = [sizing(': A, E and C onward')]

    expect(printed(contract)).toEqual([
      `${FILE}:1: steps[0]: counts device E alone, inside the group D+: the count reaches the group as "<X> onward", X at or before D`,
    ])
  })
  it('refuses a sizing step that lists no counted devices', () => {
    const contract = sampleContract()
    const scenario = firstScenario(contract)

    contract.screens.platform.invariants = {
      'seat-limit': { rule: 'At most {limit} seats.', refuses: 'saved', values: { limit: 3 } },
    }
    scenario.devices = { A: 'member', C: 'member', 'D+': 'member' }
    scenario.steps = [
      'On devices C onward in turn, sign in, until [invariant:seat-limit.limit] are',
    ]

    expect(printed(contract)).toEqual([
      `${FILE}:1: steps[0]: ends its count with no list of the devices it counts: ": " and letters of the cast joined by ", " and " and ", the last "<X> onward", X at or before D`,
    ])
  })
  it('reads a range or a list of letters whole, and refuses one that reaches into the group', () => {
    const contract = sampleContract()
    const scenario = firstScenario(contract)

    contract.screens.platform.invariants = {
      'seat-limit': { rule: 'At most {limit} seats.', refuses: 'saved', values: { limit: 4 } },
    }
    scenario.devices = { A: 'member', B: 'member', 'C+': 'member' }
    scenario.steps = [
      'On devices C onward in turn, sign in, until [invariant:seat-limit.limit] are: A and C onward',
      'Take devices A to K offline',
      'Take devices A and B offline',
      'Take devices A to B offline',
      'Bring devices B and E back online',
      'Take devices K to A offline',
      'Take devices B and C to E offline',
    ]

    expect(printed(contract)).toEqual([
      `${FILE}:1: steps[1]: names devices C to K alone, inside the group C+: its devices are named only together, as "devices C onward"`,
      `${FILE}:1: steps[4]: names device E alone, inside the group C+: its devices are named only together, as "devices C onward"`,
      `${FILE}:1: steps[5]: names devices C to K alone, inside the group C+: its devices are named only together, as "devices C onward"`,
      `${FILE}:1: steps[6]: names devices C to E alone, inside the group C+: its devices are named only together, as "devices C onward"`,
    ])
  })
  it('resolves a place named by a screen that has a binding', () => {
    const contract = sampleContract()

    firstScenario(contract).where = '[screen:sample]'

    expect(printed(contract)).toEqual([])
  })
  it('wants a named place to be a screen with a binding', () => {
    const contract = sampleContract()

    firstScenario(contract).where = '[screen:gone] then [screen:app-shell]'

    expect(printed(contract)).toEqual([
      'tests/e2e/scenarios/sample/base/thing.md:1: where: [screen:gone] is not a screen of the contract',
      'tests/e2e/scenarios/sample/base/thing.md:1: where: [screen:app-shell] names a screen with no binding, which no address opens',
    ])
  })
  it('reads past a named place to the anchor before it', () => {
    const contract = sampleContract()

    firstScenario(contract).expected = [
      '[sample.save-button] on [screen:sample] carries [code:devices-read-failed]',
    ]

    expect(printed(contract)).toEqual([
      'tests/e2e/scenarios/sample/base/thing.md:1: expected[0]: sample.save-button never carries code devices-read-failed',
    ])
  })
  it("refuses a place named by the path of its screen's first binding, naming the screen to write", () => {
    const contract = sampleContract()

    firstScenario(contract).where = '[/sample/$key] then [/elsewhere]'

    expect(printed(contract)).toEqual([
      'tests/e2e/scenarios/sample/base/thing.md:1: where: [/sample/$key] names a place by its path: write [screen:sample]',
      'tests/e2e/scenarios/sample/base/thing.md:1: where: [/elsewhere] names a place by its path, and no binding has it: write the [screen:<id>] of the screen meant',
    ])
  })
  it('takes the path of a further binding, which no screen id names', () => {
    const contract = withFurtherBinding()

    firstScenario(contract).where = '[/sample/$key/edit] then [screen:sample]'

    expect(printed(contract)).toEqual([])
  })
  it('reads past a route to the anchor before it', () => {
    const contract = withFurtherBinding()

    firstScenario(contract).expected = [
      '[sample.save-button] on [/sample/$key/edit] carries [code:devices-read-failed]',
    ]

    expect(printed(contract)).toEqual([
      'tests/e2e/scenarios/sample/base/thing.md:1: expected[0]: sample.save-button never carries code devices-read-failed',
    ])
  })
  it('pairs nothing after a mail or a notice until the text names an anchor again', () => {
    const contract = sampleContract()

    Object.assign(contract.screens.platform.actions, {
      'invite.send': {
        description: 'Sends an invitation.',
        params: { email: { type: 'string', description: 'The address.' } },
        result: 'a mail is on its way',
        codes: ['failed'],
        mail: { to: 'email', language: 'account', link: { screen: 'sample', search: 'tab' } },
        notices: [{ name: 'sent', to: 'account', language: 'account' }],
      },
    })
    firstScenario(contract).expected = [
      '[sample.save-button] carries [code:saved], and [mail:invite.send] reaches the email in the language [value:a]',
      '[sample.save-button] carries [code:saved], and [notice:invite.send.sent] reads [code:devices-read-failed]',
      '[mail:invite.send] reaches the email, then [sample.save-button] carries [code:devices-read-failed]',
    ]

    expect(printed(contract)).toEqual([
      'tests/e2e/scenarios/sample/base/thing.md:1: expected[2]: sample.save-button never carries code devices-read-failed',
    ])
  })
  it('pairs through the anchors under it: the items of a list, the options of a select, the eye of an input', () => {
    const contract = sampleContract()
    const anchors = screenIn(contract, 'sample').anchors

    anchors['sample.list.first-item'] = { kind: 'item', states: ['current'] }
    Object.assign(anchors['sample.title-input'] ?? {}, { derived: ['visibility-button'] })
    firstScenario(contract).expected = [
      'Every item of [sample.list] carries [state:current]',
      '[sample.mode-select] shows [value:b] and [sample.key-select] shows [value:k3]',
      '[sample.title-input] shows its eye with [value:show]',
      '[sample.title-input.visibility-button] carries [value:hide]',
    ]

    expect(printed(contract)).toEqual([])
  })
  it('refuses a saved state on a field that shows no stored value', () => {
    const contract = sampleContract()

    contract.vocabulary.fieldStates = { unsaved: 'held, not yet saved', saved: 'what is stored' }
    screenIn(contract, 'sample').anchors['sample.email-input'] = {
      kind: 'input',
      holdsInput: true,
      binding: { action: 'thing.createThing' },
    }
    firstScenario(contract).expected = [
      '[sample.email-input] carries [state:unsaved]',
      '[sample.email-input] carries [state:saved]',
    ]

    expect(printed(contract)).toEqual([
      'tests/e2e/scenarios/sample/base/thing.md:1: expected[1]: sample.email-input never carries state saved',
    ])
  })
  it('leaves an unknown anchor and an unknown code to their own problem', () => {
    const contract = sampleContract()

    firstScenario(contract).expected = [
      '[sample.gone-button] carries [code:saved]',
      '[sample.save-button] carries [code:lost]',
    ]

    expect(printed(contract)).toEqual([
      'tests/e2e/scenarios/sample/base/thing.md:1: expected[0]: [sample.gone-button] is not a declared anchor',
      'tests/e2e/scenarios/sample/base/thing.md:1: expected[1]: [code:lost] is not a code of the vocabulary',
    ])
  })
  it('resolves a derived anchor only through a suffix its base lists in derived', () => {
    const contract = sampleContract()

    screenIn(contract, 'sample').anchors['sample.sign-out-dialog'] = {
      kind: 'dialog',
      derived: ['confirm-button'],
    }
    firstScenario(contract).steps = [
      'Click [sample.save-button.confirm-button]',
      'Click [sample.sign-out-dialog.confirm-button]',
      'Pick [sample.mode-select.option] or [sample.mode-select.item]',
    ]

    expect(printed(contract)).toEqual([
      'tests/e2e/scenarios/sample/base/thing.md:1: steps[0]: [sample.save-button.confirm-button] is not a declared anchor',
      'tests/e2e/scenarios/sample/base/thing.md:1: steps[2]: [sample.mode-select.item] is not a declared anchor',
    ])
  })
})
