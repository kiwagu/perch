/**
 * Messages larger than one frame travel as parts: the encoded message's bytes cut into slices
 * that each fit in a frame with their envelope, put back together by the receiver before it reads
 * the message. A message's total size has no cap. A sender sends the parts of one unit one after
 * the other, never interleaved with another unit's, so a receiver holds one unit at a time per
 * subscription: a part of a new unit means the one before was cut off, and it goes.
 */

import type { MembershipGeneration } from '../protocol'

import { ROW_FRAME_BYTES } from './limits'
import type { RowPart } from './messages'

/** The bytes a part's envelope may take besides its slice: its region, ids and JSON keys. */
const PART_ENVELOPE_BYTES = 1024

/** The subscription a part must belong to: the generation it was sent under and its id. */
export interface SubscriptionRef {
  readonly generation: MembershipGeneration
  readonly sub: string
}

/** The bytes of `text` as UTF-8 carries it on the socket. */
export function encodedSize(text: string): number {
  return new TextEncoder().encode(text).length
}

/**
 * The parts of the message whose encoded bytes are `encoded`, for `unit` of a subscription: each
 * slice fits, base64 and envelope included, in `frameBytes`.
 */
export function splitParts(
  encoded: Uint8Array,
  envelope: { readonly region: string; readonly unit: string } & SubscriptionRef,
  frameBytes = ROW_FRAME_BYTES,
): RowPart[] {
  // Base64 carries 3 bytes in 4 characters.
  const slice = Math.floor((frameBytes - PART_ENVELOPE_BYTES) / 4) * 3
  const count = Math.max(1, Math.ceil(encoded.length / slice))

  return Array.from({ length: count }, (_, index) => ({
    type: 'row-part',
    region: envelope.region,
    generation: envelope.generation,
    sub: envelope.sub,
    unit: envelope.unit,
    index,
    count,
    bytes: encoded.slice(index * slice, (index + 1) * slice),
  }))
}

/** The parts of one unit gathered so far. */
interface Gathering {
  readonly key: string
  readonly unit: string
  readonly count: number
  readonly slices: Map<number, Uint8Array>
}

const sameGeneration = (a: MembershipGeneration, b: MembershipGeneration) =>
  a.at === b.at && a.id === b.id

/**
 * Puts the parts of a message back together, one unit at a time for each subscription. A part of
 * another subscription than the current one is dropped; so is a unit whose parts disagree on
 * their count or name an index outside it.
 */
export class PartAssembly {
  readonly #gathering = new Map<string, Gathering>()

  /**
   * Takes `part`, received for the subscription `current`: answers the whole message's bytes once
   * this part completed its unit, and nothing before.
   */
  take(part: RowPart, current: SubscriptionRef): Uint8Array | undefined {
    if (part.sub !== current.sub || !sameGeneration(part.generation, current.generation)) {
      return undefined
    }

    const key = `${part.generation.at}|${part.generation.id}|${part.sub}`
    const held = this.#gathering.get(key)
    const gathering =
      held !== undefined && held.unit === part.unit
        ? held
        : { key, unit: part.unit, count: part.count, slices: new Map<number, Uint8Array>() }

    this.#gathering.set(key, gathering)

    if (part.count !== gathering.count || part.index >= gathering.count) {
      this.#gathering.delete(key)

      return undefined
    }

    gathering.slices.set(part.index, part.bytes)

    if (gathering.slices.size < gathering.count) {
      return undefined
    }

    this.#gathering.delete(key)

    return joined(gathering)
  }
}

/** The slices of a complete unit, in their order, as one array of bytes. */
function joined(gathering: Gathering): Uint8Array {
  const slices = Array.from(
    { length: gathering.count },
    (_, index) => gathering.slices.get(index) ?? new Uint8Array(),
  )
  const whole = new Uint8Array(slices.reduce((length, slice) => length + slice.length, 0))
  let at = 0

  for (const slice of slices) {
    whole.set(slice, at)
    at += slice.length
  }

  return whole
}
