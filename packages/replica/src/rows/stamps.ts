/**
 * The stamp of a field's set on the row path: the counter and the peer of the write that set the
 * field's value. A scalar field is last-writer-wins: a set applies only when its stamp is greater
 * than the one stored, the counter compared first, then the peer as an unsigned 64-bit number; an
 * equal stamp is a replay and changes nothing, and a field holding its schema default, with no
 * stamp, loses to any set.
 */

import { z } from '@workspace/zod'

const MAX_PEER = (1n << 64n) - 1n

/** A Loro peer as its decimal text, the way a peer prints: 64 unsigned bits. */
const peer = z
  .string()
  .refine(
    (text) => /^\d{1,20}$/.test(text) && BigInt(text) <= MAX_PEER,
    'a peer is 64 unsigned bits in decimal',
  )

export const stamp = z.object({ counter: z.int().nonnegative(), peer })

export type Stamp = z.output<typeof stamp>

/** How `a` stands to `b`: 1 when it is greater, -1 when it is smaller, 0 when they are equal. */
export function stampOrder(a: Stamp | undefined, b: Stamp | undefined): -1 | 0 | 1 {
  if (a === undefined || b === undefined) {
    return a === b ? 0 : a === undefined ? -1 : 1
  }

  if (a.counter !== b.counter) {
    return a.counter > b.counter ? 1 : -1
  }

  const left = BigInt(a.peer)
  const right = BigInt(b.peer)

  return left === right ? 0 : left > right ? 1 : -1
}

/**
 * The stamp of a device's next set of a field, under its own `peer`: its counter is one past the
 * greatest counter of `known`, the stamps the device knows for that field in its base and in its
 * pending commands.
 */
export function nextStamp(known: readonly Stamp[], peer: string): Stamp {
  const greatest = known.reduce((counter, each) => Math.max(counter, each.counter), 0)

  return { counter: greatest + 1, peer }
}
