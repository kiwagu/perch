/**
 * Rule 1: the screen files, the platform file and the model speak only the vocabulary's
 * words. Every kind, derived suffix, code, state, role and screen name the screens and the
 * platform use is listed in `vocabulary.md`, and so is every role the model grants a
 * permission to; every derived suffix ends with a kind of the vocabulary, the kind of the part
 * it marks (`kindOf`, as the manifest's `derivedParts` says it);
 * every choice value belongs to an anchor that exists and is no visibility-button,
 * whose values its suffix defines; every code listed is
 * used somewhere; the platform's status states and reserved anchors are the vocabulary's own.
 * The platform's composites and the vocabulary's "Composites" rows name each other both ways,
 * and the item state of a composite is a row state.
 * A code the loader derived on the toast anchor needs no row: the rule row
 * `<object>-<verb>ed` stands for them all, wanted once one is derived.
 */

import { FIELD_STATES, kindOf, screenOf, VISIBILITY_BUTTON } from '../anchors'
import {
  CONFIRM_RULE_ROW,
  codeEntriesOf,
  codeNamesOf,
  jsonPath,
  MODEL_FILE,
  type Problem,
  type ScreensFile,
  TOAST_RULE_ROW,
  VOCABULARY_FILE,
} from '../files'

import {
  type Contract,
  declaredAnchors,
  has,
  type InScreens,
  isPattern,
  knownAnchors,
  locate,
  statesOf,
  visibilityButtonsOf,
} from './contract'

const FRAME_SCREEN = 'app-shell'

/** Each value of `values` that `listed` lacks, as a problem at `at[index]` (`inScreens`). */
/** A role is the contract's: of its terms file, or of the vocabulary's Roles without one. */
const ROLE = 'a role'

const unlistedIn =
  (inScreens: InScreens) =>
  (
    values: readonly string[] | undefined,
    at: readonly PropertyKey[],
    listed: ReadonlySet<string> | Record<string, unknown>,
    noun: string,
  ): Problem[] =>
    (values ?? []).flatMap((value, index) =>
      (listed instanceof Set ? listed.has(value) : has(listed, value))
        ? []
        : [
            inScreens(
              [...at, index],
              `"${value}" is not ${noun} of the ${noun === ROLE ? 'contract' : 'vocabulary'}`,
            ),
          ],
    )

function screenProblems(contract: Contract): Problem[] {
  const { vocabulary, screens } = contract
  const inScreens = locate(screens)
  const unlisted = unlistedIn(inScreens)
  const names = Object.keys(vocabulary.screenNames)
  const states = statesOf(vocabulary)
  // A field state is derived from the field, so an anchor never writes one.
  const fieldStates = Object.keys(vocabulary.fieldStates)
  const writable = new Set([
    ...Object.keys(vocabulary.appStates),
    ...Object.keys(vocabulary.containerStates),
    ...Object.keys(vocabulary.rowStates),
  ])
  const writtenFieldStates = (
    written: readonly string[] | undefined,
    at: readonly PropertyKey[],
  ): Problem[] =>
    (written ?? []).flatMap((state, index) =>
      fieldStates.includes(state) && !writable.has(state)
        ? [
            inScreens(
              [...at, index],
              `"${state}" is a field state: it is derived from the field, a screen file never writes it`,
            ),
          ]
        : [],
    )
  const anchors = declaredAnchors(screens)
  // A code the loader derived on the toast anchor or the confirmation is vouched for by its rule
  // row, not a row of its own.
  const codesFor = (anchor: string): Readonly<Record<string, unknown>> => {
    const derived = [...screens.toasts, ...screens.questions].filter(
      (each) => each.anchor === anchor,
    )

    return derived.length === 0
      ? vocabulary.codes
      : { ...vocabulary.codes, ...Object.fromEntries(derived.map(({ code }) => [code, true])) }
  }

  return screens.screens.flatMap((screen, index) => [
    ...(has(vocabulary.screenNames, screen.id)
      ? []
      : [
          inScreens(
            ['screens', index, 'id'],
            `"${screen.id}" is not a screen name of the vocabulary`,
          ),
        ]),
    ...anchors
      .filter((declared) => declared.screen === screen)
      .flatMap(({ anchor, def, at }) => [
        ...(screenOf(anchor, names) === undefined
          ? [inScreens(at, 'starts with no screen name of the vocabulary')]
          : []),
        ...(has(vocabulary.kinds, def.kind)
          ? []
          : [inScreens([...at, 'kind'], `"${def.kind}" is not a kind of the vocabulary`)]),
        ...unlisted(def.derived, [...at, 'derived'], vocabulary.suffixes, 'a derived suffix'),
        ...unlisted(def.codes, [...at, 'codes'], codesFor(anchor), 'a code'),
        ...unlisted(def.states, [...at, 'states'], states, 'a state'),
        ...writtenFieldStates(def.states, [...at, 'states']),
        ...unlisted(def.roles, [...at, 'roles'], vocabulary.roles, ROLE),
      ]),
    ...screen.bindings.flatMap((binding, at) =>
      unlisted(binding.roles, ['screens', index, 'bindings', at, 'roles'], vocabulary.roles, ROLE),
    ),
  ])
}

/** The roles of every entity's `x-perch.can` and `x-perch.read`, at their path in the model. */
const modelRoleProblems = ({ vocabulary, model }: Contract): Problem[] =>
  Object.values(model.entities).flatMap((entity) =>
    [
      ...Object.keys(entity.can ?? {}).map((role) => ({ role, at: ['can', role] })),
      ...(entity.read?.roles ?? []).map((role, index) => ({ role, at: ['read', 'roles', index] })),
    ]
      .filter(({ role }) => !has(vocabulary.roles, role))
      .map(({ role, at }) => ({
        file: MODEL_FILE,
        message: `${jsonPath(['$defs', entity.name, 'x-perch', ...at])}: "${role}" is not a role of the contract`,
      })),
  )

const inVocabulary = (message: string): Problem => ({ file: VOCABULARY_FILE, message })

function platformProblems({ vocabulary, screens }: Contract): Problem[] {
  const { actions, composites, status, reserved } = screens.platform
  const inScreens = locate(screens)
  const unlisted = unlistedIn(inScreens)
  const appStates = Object.keys(vocabulary.appStates)
  const frame = screens.screens.find((screen) => screen.id === FRAME_SCREEN)

  return [
    ...Object.entries(actions).flatMap(([name, action]) => [
      ...unlisted(action.roles, ['platform', 'actions', name, 'roles'], vocabulary.roles, ROLE),
      ...codeEntriesOf(action.codes).flatMap(({ code, at }) =>
        has(vocabulary.codes, code)
          ? []
          : [
              inScreens(
                ['platform', 'actions', name, 'codes', at],
                `"${code}" is not a code of the vocabulary`,
              ),
            ],
      ),
    ]),
    ...(status.states.join(',') === appStates.join(',')
      ? []
      : [
          inScreens(
            ['platform', 'status', 'states'],
            `must equal the app states of the vocabulary, in order: ${appStates.join(', ')}`,
          ),
        ]),
    ...Object.keys(vocabulary.reserved)
      .filter((anchor) => !reserved.includes(anchor))
      .map((anchor) =>
        inScreens(
          ['platform', 'reserved'],
          `misses the reserved anchor "${anchor}" of the vocabulary`,
        ),
      ),
    ...reserved.flatMap((anchor, index) => [
      ...(has(vocabulary.reserved, anchor)
        ? []
        : [
            inScreens(
              ['platform', 'reserved', index],
              `"${anchor}" is not a reserved anchor of the vocabulary`,
            ),
          ]),
      ...(frame !== undefined && has(frame.anchors, anchor)
        ? []
        : [
            inScreens(
              ['platform', 'reserved', index],
              `"${anchor}" is not an anchor of the ${FRAME_SCREEN} screen`,
            ),
          ]),
    ]),
    ...Object.entries(composites ?? {}).flatMap(([name, { itemState }]) => [
      ...(has(vocabulary.composites, name)
        ? []
        : [
            inScreens(
              ['platform', 'composites', name],
              `"${name}" is not a composite of the vocabulary`,
            ),
          ]),
      ...unlisted(
        [itemState],
        ['platform', 'composites', name, 'itemState'],
        new Set(Object.keys(vocabulary.rowStates)),
        'a row state',
      ),
    ]),
    ...Object.keys(vocabulary.composites)
      .filter((name) => !has(composites ?? {}, name))
      .map((name) => inVocabulary(`composite "${name}" is documented but undeclared`)),
  ]
}

function validPattern(pattern: string): boolean {
  try {
    new RegExp(pattern)

    return true
  } catch {
    return false
  }
}

function choiceValueProblems(contract: Contract): Problem[] {
  const known = knownAnchors(contract)
  const visibilityButtons = visibilityButtonsOf(contract.screens)

  return Object.entries(contract.vocabulary.choiceValues).flatMap(([anchor, rows]) => {
    const values = Object.keys(rows)
    const patterns = values.filter(isPattern)

    return [
      ...patterns
        .filter((pattern) => !validPattern(pattern))
        .map((pattern) =>
          inVocabulary(`choice values of "${anchor}": "${pattern}" is not a valid pattern`),
        ),
      ...(patterns.length > 0 && values.length > 1
        ? [inVocabulary(`choice values of "${anchor}": a pattern is the only row of its anchor`)]
        : []),
      ...(known(anchor)
        ? []
        : [inVocabulary(`choice values of "${anchor}": no such anchor in the screens`)]),
      ...(visibilityButtons.has(anchor)
        ? [
            inVocabulary(
              `choice values of "${anchor}": a ${VISIBILITY_BUTTON} carries show or hide, the values of its suffix, and takes no rows`,
            ),
          ]
        : []),
    ]
  })
}

/**
 * The codes named by an anchor's `codes` or a platform action; a flow shows only codes its
 * anchors carry (rule 8).
 */
const usedCodes = (screens: ScreensFile): Set<string> =>
  new Set([
    ...declaredAnchors(screens).flatMap(({ def }) => def.codes ?? []),
    ...Object.values(screens.platform.actions).flatMap(({ codes }) => codeNamesOf(codes)),
    ...(screens.toasts.length > 0 ? [TOAST_RULE_ROW] : []),
    ...(screens.questions.length > 0 ? [CONFIRM_RULE_ROW] : []),
  ])

/** Derived codes, the toasts' or the questions', want the vocabulary's rule row `row`. */
function ruleRowProblems(
  { vocabulary }: Contract,
  noun: string,
  derived: ReadonlyArray<{ readonly anchor: string; readonly code: string }>,
  row: string,
): Problem[] {
  const [first] = derived

  if (first === undefined || has(vocabulary.codes, row)) {
    return []
  }

  const codes = derived.map(({ code }) => code).join(', ')

  return [
    inVocabulary(
      `section "Codes": the ${noun} derived on ${first.anchor} (${codes}) want the rule row \`${row}\``,
    ),
  ]
}

function unusedCodeProblems({ vocabulary, screens }: Contract): Problem[] {
  const used = usedCodes(screens)

  return Object.keys(vocabulary.codes)
    .filter((code) => !used.has(code))
    .map((code) => inVocabulary(`code "${code}" is documented but unused`))
}

/** Every derived suffix ends with a kind of the vocabulary: the kind of the part it marks. */
const suffixKindProblems = ({ vocabulary }: Contract): Problem[] =>
  Object.keys(vocabulary.suffixes).flatMap((suffix) => {
    const kind = kindOf(suffix)

    return has(vocabulary.kinds, kind)
      ? []
      : [
          inVocabulary(
            `derived suffix "${suffix}": its kind "${kind}" is not a kind of the vocabulary`,
          ),
        ]
  })

/** The field states are the two the kit renders: a section with a row lists both, no other. */
function fieldStateProblems({ vocabulary }: Contract): Problem[] {
  const listed = Object.keys(vocabulary.fieldStates)
  const rendered: readonly string[] = FIELD_STATES

  if (listed.length === 0) {
    return []
  }

  const sharing = [
    ['an app', vocabulary.appStates],
    ['a container', vocabulary.containerStates],
    ['a row', vocabulary.rowStates],
  ] as const

  return [
    ...listed
      .filter((state) => !rendered.includes(state))
      .map((state) =>
        inVocabulary(
          `section "Field states": "${state}" is not a state the kit renders (${FIELD_STATES.join(', ')})`,
        ),
      ),
    ...rendered
      .filter((state) => !listed.includes(state))
      .map((state) =>
        inVocabulary(
          `section "Field states": "${state}" is a state the kit renders and is not listed`,
        ),
      ),
    ...sharing.flatMap(([noun, table]) =>
      listed
        .filter((state) => has(table, state))
        .map((state) =>
          inVocabulary(
            `section "Field states": "${state}" is also ${noun} state: a state name means one thing`,
          ),
        ),
    ),
  ]
}

export const vocabularyProblems = (contract: Contract): Problem[] => [
  ...screenProblems(contract),
  ...modelRoleProblems(contract),
  ...platformProblems(contract),
  ...choiceValueProblems(contract),
  ...unusedCodeProblems(contract),
  ...suffixKindProblems(contract),
  ...fieldStateProblems(contract),
  ...ruleRowProblems(contract, 'toasts', contract.screens.toasts, TOAST_RULE_ROW),
  ...ruleRowProblems(contract, 'questions', contract.screens.questions, CONFIRM_RULE_ROW),
]
