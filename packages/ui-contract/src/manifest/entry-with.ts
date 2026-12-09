import { entryOf, entryShowsOn, isUnder, type RenderedAnchor } from '../anchors'

import type { SettledContract } from './settled'

/** Whether something holds on a page: yes, no, or undecided where the page does not tell. */
export type Verdict = true | false | 'undecided'

/**
 * Whether the `with` and `without` of `anchor` and of every anchor it is declared under hold: each
 * `with` entry shows and no `without` entry does; undecided where the page does not tell. Each is
 * judged where the anchor that declares it is: one of the entry (`item` or an anchor rendered in
 * it) on `entry`, the anchors of that entry and those of the page outside the item; one outside the
 * entries (a list above them) on the whole `page`, as the page-wide check judges it.
 */
export function withHolds(
  contract: SettledContract,
  anchor: string,
  item: string,
  entry: readonly RenderedAnchor[],
  page: readonly RenderedAnchor[],
): Verdict {
  const holds = Object.entries(contract.ids).flatMap(([name, def]) => {
    if (!isUnder(name, anchor)) {
      return []
    }

    const scope = name === item || entryOf(name, contract.ids) === item ? entry : page

    return [
      ...(def.with ?? []).map((each) => entryShowsOn(each, scope)),
      ...(def.without ?? []).map((each) => {
        const shows = entryShowsOn(each, scope)

        return shows === undefined ? undefined : !shows
      }),
    ]
  })

  return holds.includes(false) ? false : holds.every((each) => each === true) ? true : 'undecided'
}
