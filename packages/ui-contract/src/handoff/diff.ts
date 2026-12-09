/**
 * What a change does to the contract, for its hand-over: the screens, anchors, codes, entities,
 * fields and activities one contract adds or removes against another, the anchors it renames, the
 * derived parts (a password input's visibility-button among them), the composites the platform
 * declares, the codes, the states, the roles and the error fields it adds or removes on the anchors
 * both hold (written or derived, so a constraint added to the model shows as the code it gives),
 * when each anchor shows (its `with` and `without`), who each route serves (its guard and its
 * roles), the search parameters of each route (written or derived: a mail link's token with its
 * key), the platform action each list reads with its params and its paging, the fields that start
 * or stop holding input or having to be filled, the controls that start or stop asking before their flow leaves the
 * screen, with the fields the leave loses, the messages that rank their codes, with their order,
 * the actions that leave what the user typed behind and how each leave that would lose it asks, the
 * notices the platform actions declare, the default length the platform declares, the transitions
 * it adds or removes in each activity both contracts hold, the lines of the flow it adds or removes
 * in each screen both hold (a flow added or removed whole, every line; so a contract written
 * shorter that loads to the same flows shows no change), the platform values it adds, removes or
 * changes, the platform actions it adds or removes, the lines of each platform action it adds,
 * removes or changes (its parameters, result, codes, roles, the reads it changes, mail and
 * notices), the reads each action of the model comes to change or stops changing, and each
 * description the files write that it adds, removes or changes, with its length on each side.
 */

import { type Contract, codesOf } from '../check'
import type { Activity, Flow, ModelAction, ModelEntity } from '../files'

import { actionLines, changesLines, invariantLines } from './action-lines'
import { branchesOf } from './activities'
import { anchorChanges, carriedChanges, declaredChanges } from './anchor-changes'
import { byName, type Change, changeOf } from './change'
import { type DescriptionChange, descriptionChanges } from './description-changes'
import { flowLines } from './flow-lines'
import { routeAccessLines } from './route-access'
import { type SearchChanges, searchChanges } from './search-changes'
import { sourceLines } from './source-lines'
import { type ValueChanges, valueChanges } from './value-changes'
import { wordOf } from './value-words'
import { type VisibilityChanges, visibilityChanges } from './visibility-changes'

export interface ContractChanges {
  anchors: Change & { renamed: Array<{ from: string; to: string }> }
  /** As `<anchor>.<suffix>`, the derived parts the anchors both contracts hold render. */
  derived: Change
  /** By name, the composites the platform declares. */
  composites: Change
  codes: Change
  /** As `<anchor> <code>`, on the anchors both contracts hold (a renamed one by its new name). */
  anchorCodes: Change
  /** As `<anchor> <state>`, the data-states of the anchors both contracts hold, renamed as above. */
  anchorStates: Change
  /** As `<anchor> <role>`, the roles each anchor both contracts hold is shown to, renamed as above. */
  anchorRoles: Change
  /**
   * The entry conditions of every anchor either side declares, as `<anchor> <field> <value>`, one
   * line per value: an anchor added or removed whole shows its conditions; one renamed is compared
   * under its new name.
   */
  anchorEntries: Change
  visibility: VisibilityChanges
  /** As `<error> <code> -> <field>`, on the errors both contracts hold. */
  errorFields: Change
  /** As `<anchor>`, the fields that hold input, on the anchors both contracts hold. */
  inputs: Change
  /** As `<anchor> shows no state colour`, the fields that drop it, on the anchors both contracts hold. */
  stateColours: Change
  /** As `<anchor> must be filled`, the fields marked `required`, on the anchors both contracts hold. */
  requiredFields: Change
  /** As `<anchor> asks <code>`, the controls that ask before a destructive action. */
  questions: Change
  /**
   * As `<anchor> leaves losing <field>, <field>`, the controls whose flow moves to another screen
   * and ask before it, with the fields the move loses: other fields show as the old line removed
   * and the new one added.
   */
  leaveQuestions: Change
  /**
   * As `<anchor> ranks <code> > <code>`, the messages that rank their codes, each with its order:
   * a new order shows as the old line removed and the new one added.
   */
  ranks: Change
  /** As the action's name, the actions that leave what the user typed behind. */
  leaving: Change
  /** As `<leave>: <how it asks>`, and `question: <dialog>`: how each leave that would lose unsaved input asks first. */
  unsavedInput: Change
  /** As `<action>.<name>`, the notices the platform actions declare. */
  notices: Change
  /** As `<keyword> <value>` (`maxLength 80`), what the platform's `defaults` declares. */
  defaults: Change
  screens: Change
  /** As `<path> guard <guard>` and `<path> serves <role>`, who each route serves (`routeAccessLines`). */
  routeAccess: Change
  /** As `<path> search <name>: <keywords>`, the parameters of each route added and removed, and each keyword changed. */
  routeSearch: SearchChanges
  /** As `<anchor> reads platform.<action> [<param>=...] [paged]`, each list's source (`sourceLines`). */
  sources: Change
  entities: Change
  /** As `entity.field`. */
  fields: Change
  /** By id; per activity both hold, its transitions as `<state> on <anchor> -> <target>`. */
  activities: Change & { transitions: Record<string, Change> }
  /**
   * Per screen both contracts hold with a flow on either side, by its id, the lines of the flow
   * (`flowLines`: initial states, the codes each guard by failure code takes, addresses,
   * entries, exits, transitions with their targets, guards and effects, invokes and their
   * outcomes, final states; descriptions and guard sentences aside), a flow
   * one side lacks having none.
   */
  flows: Record<string, Change>
  /**
   * By name, the platform values added and removed, and of each value both hold each keyword
   * changed, as `<name> <keyword> <before> -> <after>` (`valueChanges`).
   */
  values: ValueChanges
  /** By name, the platform actions. */
  actions: Change
  /**
   * Per platform action either contract holds, by its name, the lines of the action
   * (`actionLines`: its parameters with their types, its result, its codes, its roles, the
   * reads it changes, its mail and its notices; descriptions aside), an action one side lacks
   * having none, so an action added or removed whole shows every line: nothing else in the
   * summary says its mail.
   */
  actionLines: Record<string, Change>
  /**
   * Per invariant of the platform either contract holds, by its name, its lines (`rule: <text>` with its values written in,
   * `refuses <code>` and `value <name>: <value>`), an invariant one side lacks having none.
   */
  invariantLines: Record<string, Change>
  /**
   * Per entity whose read rule (`x-perch.read`) either contract holds, by its name, its lines
   * (`role <role>`, `visible by <field>`); an entity with no read rule on either side is left out.
   */
  readLines: Record<string, Change>
  /**
   * Per action of the model either contract holds, by `<entity>.<action>`, the reads its
   * `changes` names, as `changes <read>`, an action one side lacks naming none.
   */
  modelActionLines: Record<string, Change>
  /** By place, each written description added, removed or changed, with its length on each side. */
  descriptions: DescriptionChange[]
}

/** The platform actions of a contract by name; none for a contract left undefined. */
const actionsOf = (contract: Contract | undefined) => contract?.screens.platform.actions ?? {}

/** Per platform action either contract holds, by its name, the lines added and removed. */
function actionLineChanges(
  before: Contract | undefined,
  after: Contract | undefined,
): ContractChanges['actionLines'] {
  const was = actionsOf(before)
  const is = actionsOf(after)
  const names = [...new Set([...Object.keys(was), ...Object.keys(is)])].sort(byName)

  return Object.fromEntries(
    names.map((name) => [name, changeOf(actionLines(was[name]), actionLines(is[name]))]),
  )
}

/** Per invariant of the platform either contract holds, by its name, the lines added and removed. */
function invariantLineChanges(
  before: Contract | undefined,
  after: Contract | undefined,
): ContractChanges['invariantLines'] {
  const was = before?.screens.platform.invariants ?? {}
  const is = after?.screens.platform.invariants ?? {}
  const names = [...new Set([...Object.keys(was), ...Object.keys(is)])].sort(byName)

  return Object.fromEntries(
    names.map((name) => [name, changeOf(invariantLines(was[name]), invariantLines(is[name]))]),
  )
}

/** The lines of an entity's read rule: each role that reads every entry, and its visible field. */
const readLinesOf = (entity: ModelEntity | undefined): string[] => [
  ...(entity?.read?.roles ?? []).map((role) => `role ${role}`),
  ...(entity?.read?.visibleBy === undefined ? [] : [`visible by ${entity.read.visibleBy}`]),
]

/** Per entity whose read rule either contract holds, by its name, the lines added and removed. */
function readLineChanges(
  before: Contract | undefined,
  after: Contract | undefined,
): ContractChanges['readLines'] {
  const was = before?.model.entities ?? {}
  const is = after?.model.entities ?? {}
  const names = [...new Set([...Object.keys(was), ...Object.keys(is)])]
    .filter((name) => was[name]?.read !== undefined || is[name]?.read !== undefined)
    .sort(byName)

  return Object.fromEntries(
    names.map((name) => [name, changeOf(readLinesOf(was[name]), readLinesOf(is[name]))]),
  )
}

/** The actions of the model by `<entity>.<action>`; none for a contract left undefined. */
const modelActionsOf = (contract: Contract | undefined): Map<string, ModelAction> =>
  new Map(
    Object.values(contract?.model.entities ?? {}).flatMap(({ name, actions }) =>
      Object.entries(actions).map(([action, def]) => [`${name}.${action}`, def] as const),
    ),
  )

/** Per action of the model either contract holds, by `<entity>.<action>`, the reads it changes. */
function modelActionLineChanges(
  before: Contract | undefined,
  after: Contract | undefined,
): ContractChanges['modelActionLines'] {
  const was = modelActionsOf(before)
  const is = modelActionsOf(after)
  const names = [...new Set([...was.keys(), ...is.keys()])].sort(byName)

  return Object.fromEntries(
    names.map((name) => [
      name,
      changeOf(changesLines(was.get(name)?.changes), changesLines(is.get(name)?.changes)),
    ]),
  )
}

/** How each leave that would lose unsaved input asks, as `<leave>: <how>`; none when undeclared. */
const unsavedInputOf = (contract: Contract | undefined): string[] =>
  Object.entries(contract?.screens.platform.unsavedInput ?? {}).map(
    ([leave, how]) => `${leave}: ${how}`,
  )

/** The notices the platform actions declare, as `<action>.<name>`; none when undeclared. */
const noticesOf = (contract: Contract | undefined): string[] =>
  Object.entries(contract?.screens.platform.actions ?? {}).flatMap(([action, { notices }]) =>
    (notices ?? []).map(({ name }) => `${action}.${name}`),
  )

/** What the platform's `defaults` declares, as `<keyword> <value>`; none when undeclared. */
const defaultsOf = (contract: Contract | undefined): string[] =>
  Object.entries(contract?.screens.platform.defaults ?? {}).map(
    ([keyword, value]) => `${keyword} ${wordOf(value)}`,
  )

const fieldsOf = (contract: Contract | undefined): string[] =>
  Object.values(contract?.model.entities ?? {}).flatMap(({ name, fields }) =>
    Object.keys(fields).map((field) => `${name}.${field}`),
  )

/** The activities added and removed, and the transitions changed in each one both hold. */
function activityChanges(
  before: Contract | undefined,
  after: Contract | undefined,
): ContractChanges['activities'] {
  const was = new Map((before?.activities ?? []).map((activity) => [activity.id, activity]))
  const is = new Map((after?.activities ?? []).map((activity) => [activity.id, activity]))
  const transitionsOf = (activity: Activity): string[] =>
    branchesOf(activity).map(({ state, anchor, target }) => `${state} on ${anchor} -> ${target}`)

  return {
    ...changeOf([...was.keys()], [...is.keys()]),
    transitions: Object.fromEntries(
      [...is].flatMap(([id, activity]) => {
        const old = was.get(id)

        return old === undefined
          ? []
          : [[id, changeOf(transitionsOf(old), transitionsOf(activity))]]
      }),
    ),
  }
}

/** Each screen's flow, by the screen's id, undefined for a screen without one. */
const flowsOf = (contract: Contract | undefined): Map<string, Flow | undefined> =>
  new Map((contract?.screens.screens ?? []).map(({ id, flow }) => [id, flow]))

/** The lines of a flow, none for a screen without one. */
const linesOf = (flow: Flow | undefined): string[] => (flow === undefined ? [] : flowLines(flow))

/**
 * Per screen both contracts hold, with a flow on either side, the lines of the flow added and
 * removed: a flow one side lacks has no lines, so a flow added or removed whole shows every line.
 * A screen added or removed whole is a change of `screens` alone.
 */
function flowChanges(
  before: Contract | undefined,
  after: Contract | undefined,
): ContractChanges['flows'] {
  const was = flowsOf(before)

  return Object.fromEntries(
    [...flowsOf(after)].flatMap(([id, flow]) => {
      const old = was.get(id)

      return !was.has(id) || (old === undefined && flow === undefined)
        ? []
        : [[id, changeOf(linesOf(old), linesOf(flow))]]
    }),
  )
}

/** The changes from `before` to `after`; a contract left undefined is an empty one. */
export function diffContracts(
  before: Contract | undefined,
  after: Contract | undefined,
): ContractChanges {
  const anchors = anchorChanges(before, after)

  return {
    anchors,
    derived: carriedChanges(before, after, anchors.renamed, (def) => def.derived ?? [], '.'),
    composites: changeOf(
      Object.keys(before?.screens.platform.composites ?? {}),
      Object.keys(after?.screens.platform.composites ?? {}),
    ),
    codes: changeOf(
      before === undefined ? [] : [...codesOf(before.vocabulary, before.screens)],
      after === undefined ? [] : [...codesOf(after.vocabulary, after.screens)],
    ),
    anchorCodes: carriedChanges(before, after, anchors.renamed, (def) => def.codes ?? []),
    anchorStates: carriedChanges(before, after, anchors.renamed, (def) => def.states ?? []),
    anchorRoles: carriedChanges(before, after, anchors.renamed, (def) => def.roles ?? []),
    anchorEntries: declaredChanges(before, after, anchors.renamed, (def) =>
      Object.entries(def.entry ?? {}).flatMap(([field, values]) =>
        values.map((value) => `${field} ${value}`),
      ),
    ),
    visibility: visibilityChanges(before, after, anchors.renamed),
    errorFields: carriedChanges(before, after, anchors.renamed, (def) =>
      Object.entries(def.fields ?? {}).map(([code, field]) => `${code} -> ${field}`),
    ),
    inputs: carriedChanges(before, after, anchors.renamed, (def) =>
      def.holdsInput === true ? ['holds input'] : [],
    ),
    stateColours: carriedChanges(before, after, anchors.renamed, (def) =>
      def.marksState === false ? ['shows no state colour'] : [],
    ),
    requiredFields: carriedChanges(before, after, anchors.renamed, (def) =>
      def.required === true ? ['must be filled'] : [],
    ),
    questions: carriedChanges(before, after, anchors.renamed, (def) =>
      def.asks === undefined ? [] : [`asks ${def.asks.code}`],
    ),
    leaveQuestions: carriedChanges(before, after, anchors.renamed, (def) =>
      def.leaves === undefined ? [] : [`leaves losing ${def.leaves.loses.join(', ')}`],
    ),
    ranks: carriedChanges(before, after, anchors.renamed, (def) =>
      def.ranked === true ? [`ranks ${(def.codes ?? []).join(' > ')}`] : [],
    ),
    leaving: changeOf(
      before?.screens.platform.leaving ?? [],
      after?.screens.platform.leaving ?? [],
    ),
    unsavedInput: changeOf(unsavedInputOf(before), unsavedInputOf(after)),
    notices: changeOf(noticesOf(before), noticesOf(after)),
    defaults: changeOf(defaultsOf(before), defaultsOf(after)),
    screens: changeOf(
      (before?.screens.screens ?? []).map(({ id }) => id),
      (after?.screens.screens ?? []).map(({ id }) => id),
    ),
    routeAccess: changeOf(routeAccessLines(before), routeAccessLines(after)),
    routeSearch: searchChanges(before, after),
    sources: changeOf(sourceLines(before), sourceLines(after)),
    entities: changeOf(
      Object.keys(before?.model.entities ?? {}),
      Object.keys(after?.model.entities ?? {}),
    ),
    fields: changeOf(fieldsOf(before), fieldsOf(after)),
    activities: activityChanges(before, after),
    flows: flowChanges(before, after),
    values: valueChanges(before, after),
    actions: changeOf(Object.keys(actionsOf(before)), Object.keys(actionsOf(after))),
    actionLines: actionLineChanges(before, after),
    invariantLines: invariantLineChanges(before, after),
    readLines: readLineChanges(before, after),
    modelActionLines: modelActionLineChanges(before, after),
    descriptions: descriptionChanges(before, after, anchors.renamed),
  }
}
