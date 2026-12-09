/**
 * The units a subscription's rows travel in. A unit is applied by the device once its last frame
 * arrived: a step that must land whole (a subscribe's form changes, a live difference) is one unit
 * of as many frames as it takes; the rest of a subscribe's answer goes as units of one frame each,
 * so an answer cut off midway keeps what arrived. A frame larger than the budget travels as parts.
 */

import type { MembershipGeneration } from '../../protocol'
import {
  encodedSize,
  encodeRowMessage,
  type RowRemoval,
  type RowServerMessage,
  type RowsFrame,
  type RowUpsert,
  rowServerMessage,
  splitParts,
} from '../../rows'

/** Where a subscription's frames go: its region, its membership's generation and its id. */
export interface Envelope {
  readonly region: string
  readonly generation: MembershipGeneration
  readonly sub: string
}

/** The messages of one unit, in order. */
export interface Unit {
  readonly id: string
  readonly frames: readonly RowServerMessage[]
}

type Item = { readonly upsert: RowUpsert } | { readonly removal: RowRemoval }

/** A `rows` frame of `unit` holding `items`. */
function frameOf(envelope: Envelope, unit: string, items: readonly Item[]): RowsFrame {
  return {
    type: 'rows',
    ...envelope,
    unit,
    last: true,
    complete: false,
    upserts: items.flatMap((item) => ('upsert' in item ? [item.upsert] : [])),
    removals: items.flatMap((item) => ('removal' in item ? [item.removal] : [])),
  }
}

const sizeOf = (frame: RowsFrame) => encodedSize(encodeRowMessage(rowServerMessage, frame))

/** `items` cut into the groups of frames under `frameBytes`, removals first; one empty group for none. */
function grouped(
  envelope: Envelope,
  items: readonly Item[],
  frameBytes: number,
): Array<readonly Item[]> {
  const empty = sizeOf(frameOf(envelope, 'unit', []))
  const groups: Item[][] = []
  let current: Item[] = []
  let size = empty

  for (const item of items) {
    const itemSize = sizeOf(frameOf(envelope, 'unit', [item])) - empty

    if (current.length > 0 && size + itemSize > frameBytes) {
      groups.push(current)
      current = []
      size = empty
    }

    current.push(item)
    size += itemSize
  }

  groups.push(current)

  return groups
}

const itemsOf = (upserts: readonly RowUpsert[], removals: readonly RowRemoval[]): Item[] => [
  ...removals.map((removal) => ({ removal })),
  ...upserts.map((upsert) => ({ upsert })),
]

/** One unit holding `upserts` and `removals` in as many frames as the budget takes. */
export function wholeUnit(
  envelope: Envelope,
  upserts: readonly RowUpsert[],
  removals: readonly RowRemoval[],
  frameBytes: number,
): Unit {
  const id = crypto.randomUUID()
  const groups = grouped(envelope, itemsOf(upserts, removals), frameBytes)

  return {
    id,
    frames: groups.map((items, at) => ({
      ...frameOf(envelope, id, items),
      last: at === groups.length - 1,
    })),
  }
}

/** Units of one frame each holding `upserts` and `removals`; none when there are none. */
export function frameUnits(
  envelope: Envelope,
  upserts: readonly RowUpsert[],
  removals: readonly RowRemoval[],
  frameBytes: number,
): Unit[] {
  const items = itemsOf(upserts, removals)

  return items.length === 0
    ? []
    : grouped(envelope, items, frameBytes).map((group) => {
        const id = crypto.randomUUID()

        return { id, frames: [frameOf(envelope, id, group)] }
      })
}

/**
 * `units` with the last frame of the last one marked `complete`: the end of a subscribe's answer.
 * An answer with no rows is one empty frame.
 */
export function completed(envelope: Envelope, units: readonly Unit[]): Unit[] {
  const id = crypto.randomUUID()
  const all = units.length > 0 ? units : [{ id, frames: [frameOf(envelope, id, [])] }]

  return all.map((unit, at) =>
    at < all.length - 1
      ? unit
      : {
          ...unit,
          frames: unit.frames.map((frame, index) =>
            index === unit.frames.length - 1 && frame.type === 'rows'
              ? { ...frame, complete: true }
              : frame,
          ),
        },
  )
}

/** The messages that carry `message` on the socket: itself, or its parts when it is larger than a frame. */
export function wireOf(message: RowServerMessage, frameBytes: number): RowServerMessage[] {
  const text = encodeRowMessage(rowServerMessage, message)

  if (encodedSize(text) <= frameBytes || message.type === 'row-part') {
    return [message]
  }

  const unit = message.type === 'rows' ? message.unit : crypto.randomUUID()

  return splitParts(new TextEncoder().encode(text), { ...message, unit }, frameBytes)
}
