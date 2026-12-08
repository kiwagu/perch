/**
 * The settled check's pass over the entries of a list whose anchors show by their row (`entry`):
 * each item that holds such an anchor is judged alone, by the row facts it reports
 * (`data-row-<field>`), the item each anchor reports it sits in, and the reader of the page.
 *
 * - Facts: a visible item reports each field the conditions under it read and its entity's owner
 *   field, each value of an enum one of its values; the state reports its reader; each anchor under
 *   it reports the item it sits in.
 * - The right item: an anchor's reported item is the entry the contract places it in, and its id
 *   that of exactly one visible item of the page.
 * - The predicate (`entryShows`): over the anchor and every anchor it is declared under, each
 *   `entry` condition against the row, `roles` against the reader's roles, and `own`: true for the
 *   row's owner, false for another reader none of whose roles changes any entry (`can`, an
 *   operation but create on `any`), else undecided. False if any part is, true if all are.
 * - Absence: an anchor is not visible on an entry where the predicate is false.
 * - The reader's read: an entity with a read rule shows no row its reader may not read (not its
 *   owner, none of `read.roles`, and not `organisation` in its `visibleBy` field to a member of
 *   the organisation), by the reader's `organisationRoles`, its roles in the organisation the page
 *   shows; an anchor's `roles` are judged by every role it holds (`roles`), a platform role too.
 * - Presence: where the predicate is true and the state renders the anchor, it is visible on that
 *   entry; waived only on the one entry that shows an anchor of the item's, not one that shows by
 *   its row, which the current state lists: the entry it acts on (the note being edited).
 * - Only an anchor that shows by its row must report the item it sits in; another of the item's
 *   part may be rendered outside the list (a create form). Each visible item reports its own
 *   `data-id`, each once; `with` and `without` are judged on the entry the anchor is on.
 * - The facts an item reports are those `rowFactsOf` derives, as the sources check wants them.
 *
 * A screen with no `entry` anchor is left alone, so every other screen settles as before.
 */

import {
  admits,
  ENTRY_KINDS,
  entryOf,
  entryShowsOn,
  GUEST,
  heldRoles,
  IDENTITY,
  isRendered,
  isUnder,
  type RenderedAnchor,
  type RenderedAt,
  rowFactsOf,
  type SettledState,
  VISIBILITY_FIELD_VALUES,
} from '../anchors'
import { entityAccessSchema } from '../schemas'

import type { SettledContract } from './settled'

/** What a row of an entity is judged by: its owner field, its read rule, its abilities. */
interface RowRules {
  readonly owner?: string
  readonly read?: { readonly roles: readonly string[]; readonly visibleBy?: string | undefined }
  readonly can?: Readonly<Record<string, Readonly<Record<string, 'any' | 'own'>>>>
  /** Each field's enum, by field name, for the fields that have one. */
  readonly enums: Readonly<Record<string, readonly string[]>>
}

/** What the pass reads of the settled page. */
export interface RowPage {
  readonly contract: SettledContract
  readonly screen: string
  readonly at: RenderedAt
  readonly anchors: readonly RenderedAnchor[]
  readonly where: string
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** The rules of `entity`'s rows in the manifest's `model`; a malformed one throws, naming it. */
function rowRulesOf(model: Readonly<Record<string, unknown>>, entity: string): RowRules {
  const definitions = model['$defs']
  const definition = isRecord(definitions) ? definitions[entity] : undefined
  const access = entityAccessSchema.safeParse(isRecord(definition) ? definition['x-perch'] : {})

  if (!access.success) {
    throw new Error(
      `the model's ${entity} says who reads or changes its rows in a form the check cannot read`,
    )
  }

  const properties =
    isRecord(definition) && isRecord(definition['properties']) ? definition['properties'] : {}
  const enums = Object.fromEntries(
    Object.entries(properties).flatMap(([field, value]) =>
      isRecord(value) && Array.isArray(value['enum']) ? [[field, value['enum'].map(String)]] : [],
    ),
  )
  const { owner, read, can } = access.data

  return {
    ...(owner === undefined ? {} : { owner }),
    ...(read === undefined ? {} : { read }),
    ...(can === undefined ? {} : { can }),
    enums,
  }
}

type Verdict = true | false | 'undecided'

/** Whether `anchor` shows on an entry with `row`, to `reader`, and if not, why. */
function entryShows(
  contract: SettledContract,
  anchor: string,
  row: Readonly<Record<string, string>>,
  reader: NonNullable<SettledState['reader']>,
  rules: RowRules,
): { verdict: Verdict; why?: string } {
  const held = heldRoles(true, reader.roles)
  const owner = rules.owner === undefined ? undefined : row[rules.owner]
  const changesAny = reader.roles.some((role) =>
    Object.entries(rules.can?.[role] ?? {}).some(
      ([operation, scope]) => operation !== 'create' && scope === 'any',
    ),
  )
  let verdict: Verdict = true

  for (const [name, def] of Object.entries(contract.ids).filter(([each]) =>
    isUnder(each, anchor),
  )) {
    for (const [field, values] of Object.entries(def.entry ?? {})) {
      const value = row[field]

      if (value === undefined || !(rules.enums[field]?.includes(value) ?? true)) {
        verdict = 'undecided'
      } else if (!values.includes(value)) {
        return { verdict: false, why: `its ${field} is ${value}, not ${values.join(' or ')}` }
      }
    }

    if (def.roles !== undefined && !admits(def.roles, held)) {
      return { verdict: false, why: `its reader holds none of ${def.roles.join(', ')} (${name})` }
    }

    if (def.own === true && owner !== reader.id) {
      if (owner === undefined || changesAny) {
        verdict = 'undecided'
      } else {
        return {
          verdict: false,
          why: `its reader ${reader.id} does not own the row and no role of the reader's changes any entry`,
        }
      }
    }
  }

  return { verdict }
}

/**
 * Whether the reader belongs to the organisation whose rows the page shows: it holds a role there
 * (`organisationRoles`; `guest` and `identity` are no role in an organisation).
 */
const isMember = (reader: NonNullable<SettledState['reader']>): boolean =>
  reader.organisationRoles.some((role) => role !== GUEST && role !== IDENTITY)

/**
 * Whether `reader` may read a row with `row` by the entity's read rule; true too where a fact the
 * rule reads is missing, which the facts' own problem reports.
 */
function mayRead(
  row: Readonly<Record<string, string>>,
  reader: NonNullable<SettledState['reader']>,
  rules: RowRules,
): boolean {
  const { read } = rules

  const unknown =
    (rules.owner !== undefined && row[rules.owner] === undefined) ||
    (read?.visibleBy !== undefined && row[read.visibleBy] === undefined)

  return (
    read === undefined ||
    unknown ||
    (rules.owner !== undefined && row[rules.owner] === reader.id) ||
    read.roles.some((role) => reader.organisationRoles.includes(role)) ||
    (read.visibleBy !== undefined &&
      row[read.visibleBy] === VISIBILITY_FIELD_VALUES[1] &&
      isMember(reader))
  )
}

/**
 * Whether the `with` and `without` of `anchor` and of every anchor it is declared under hold on
 * `scope` (the anchors of one entry and those of the page outside the item): each `with` entry
 * shows and no `without` entry does; undecided where the page does not tell.
 */
function withHolds(
  contract: SettledContract,
  anchor: string,
  scope: readonly RenderedAnchor[],
): Verdict {
  const defs = Object.entries(contract.ids).flatMap(([name, def]) =>
    isUnder(name, anchor) ? [def] : [],
  )
  const holds = [
    ...defs.flatMap((def) => def.with ?? []).map((entry) => entryShowsOn(entry, scope)),
    ...defs
      .flatMap((def) => def.without ?? [])
      .map((entry) => {
        const shows = entryShowsOn(entry, scope)

        return shows === undefined ? undefined : !shows
      }),
  ]

  return holds.includes(false) ? false : holds.every((each) => each === true) ? true : 'undecided'
}

/** The problems of the entries of `item`, whose anchors in `held` some show by their row. */
function itemProblems(
  page: RowPage,
  settled: SettledState,
  item: string,
  held: readonly string[],
  rules: RowRules,
): string[] {
  const { contract, at, anchors, where } = page
  const conditioned = held.filter((anchor) =>
    Object.entries(contract.ids).some(
      ([name, def]) => isUnder(name, anchor) && def.entry !== undefined,
    ),
  )
  const items = anchors.filter((each) => each.anchor === item && each.visible)
  const fields = rowFactsOf(
    conditioned.flatMap((anchor) =>
      Object.entries(contract.ids).flatMap(([name, def]) => (isUnder(name, anchor) ? [def] : [])),
    ),
    rules,
  )
  const { reader } = settled
  const problems: string[] = []
  const counted = new Map<string, number>()

  for (const { dataId } of items) {
    if (dataId === undefined || dataId === '') {
      problems.push(`${where}: a visible ${item} reports no data-id, which tells its row apart`)
    } else {
      counted.set(dataId, (counted.get(dataId) ?? 0) + 1)
    }
  }

  for (const [id, count] of counted) {
    if (count > 1) {
      problems.push(`${where}: two visible ${item} report the data-id ${id}`)
    }
  }

  if (items.length > 0 && reader === undefined) {
    problems.push(
      `${where}: the settled state reports no reader, which the entry conditions of ${item} need`,
    )
  }

  for (const each of items) {
    for (const field of fields) {
      const value = each.row?.[field]
      const allowed = rules.enums[field]

      if (value === undefined) {
        problems.push(
          `${where}: ${item} ${each.dataId ?? ''} reports no ${field} on its row (data-row-${field}), which the entry conditions under it read`,
        )
      } else if (allowed !== undefined && !allowed.includes(value)) {
        problems.push(
          `${where}: ${item} ${each.dataId ?? ''} reports ${field} "${value}", which is none of ${allowed.join(', ')}`,
        )
      }
    }
  }

  /** The entries the page shows each anchor of `held` on, by the id of its item. */
  const on = new Map<string, RenderedAnchor[]>()

  for (const element of anchors.filter((each) => held.includes(each.anchor))) {
    const { entry } = element
    // Only an anchor that shows by its row must say which entry it is on: another of the item's
    // part may be rendered outside the list (a create form), and says nothing.
    const tied = conditioned.includes(element.anchor)

    if (entry === undefined) {
      if (tied) {
        problems.push(`${where}: "${element.anchor}" reports no item it sits in`)
      }
    } else if (entry.anchor !== item) {
      problems.push(
        `${where}: "${element.anchor}" reports the item "${entry.anchor}", but it sits in "${item}"`,
      )
    } else {
      const matching = items.filter(({ dataId }) => dataId === entry.id).length

      if (matching === 0) {
        problems.push(
          `${where}: "${element.anchor}" reports ${item} ${entry.id}, which no visible item of the page is`,
        )
      } else if (matching > 1) {
        problems.push(
          `${where}: "${element.anchor}" reports ${item} ${entry.id}, which two visible items of the page are`,
        )
      } else {
        on.set(entry.id, [...(on.get(entry.id) ?? []), element])
      }
    }
  }

  if (reader === undefined) {
    return problems
  }

  // The entry the state acts on: the one entry that shows an anchor of the item's, not one that
  // shows by its row, which the current state lists (the edit form of the note being edited).
  const listedNow = (anchor: string) => at.rendered.some((name) => isUnder(name, anchor))
  const actingOn = [...on].filter(([, shown]) =>
    shown.some(
      ({ anchor, visible }) => visible && !conditioned.includes(anchor) && listedNow(anchor),
    ),
  )
  const actedOnId = actingOn.length === 1 ? actingOn[0]?.[0] : undefined

  for (const each of items) {
    const id = each.dataId ?? ''

    if (id === '') {
      continue
    }

    const row = each.row ?? {}
    const shownHere = on.get(id) ?? []
    const actedOn = id === actedOnId
    // What a `with` or `without` of an anchor on this entry is judged on: the anchors on the same
    // entry, and the page's anchors outside the item.
    const scope = [...shownHere, ...anchors.filter((element) => !held.includes(element.anchor))]

    if (!mayRead(row, reader, rules)) {
      problems.push(`${where}: ${item} ${id} shows a row its reader may not read`)
    }

    for (const anchor of conditioned) {
      const { verdict, why } = entryShows(contract, anchor, row, reader, rules)
      const visible = shownHere.some((element) => element.anchor === anchor && element.visible)
      const together = withHolds(contract, anchor, scope)

      if ((verdict === false || together === false) && visible) {
        problems.push(
          `${where}: "${anchor}" is visible on ${item} ${id}, where it does not show: ${verdict === false ? why : 'its with or without does not hold there'}`,
        )
      }

      if (verdict === true && together === true && !visible && !actedOn && isRendered(at, anchor)) {
        problems.push(`${where}: "${anchor}" is not visible on ${item} ${id}, where it shows`)
      }
    }
  }

  return problems
}

/** The problems of the entries of the page's screen whose anchors show by their row. */
export function rowProblems(page: RowPage, settled: SettledState): string[] {
  const { contract, screen, where } = page
  const ids = Object.fromEntries(
    Object.entries(contract.ids).filter(([, def]) => def.screen === screen),
  )
  const items = new Map<string, string[]>()

  for (const anchor of Object.keys(ids)) {
    const item = entryOf(anchor, ids)

    if (item !== undefined && ENTRY_KINDS.has(ids[item]?.kind ?? '')) {
      items.set(item, [...(items.get(item) ?? []), anchor])
    }
  }

  const holding = [...items].filter(([, held]) =>
    held.some((anchor) =>
      Object.entries(ids).some(([name, def]) => isUnder(name, anchor) && def.entry !== undefined),
    ),
  )

  if (holding.length === 0) {
    return []
  }

  const { model } = contract

  if (model === undefined) {
    return holding.map(
      ([item]) =>
        `${where}: the manifest gives no model, which the entry conditions of ${item} read`,
    )
  }

  return holding.flatMap(([item, held]) =>
    itemProblems(page, settled, item, held, rowRulesOf(model, ids[item]?.dataId ?? '')),
  )
}
