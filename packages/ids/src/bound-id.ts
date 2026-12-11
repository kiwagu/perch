/**
 * Row ids bound to their creator. A device mints the id of a row it creates in the workspace id
 * format, but its random segment is not random: it is the first 80 bits of SHA-256 over the
 * creator's identity id and a fresh seed. The gateway recomputes it from the actor and the seed
 * the create carries and refuses a mismatch, so a create can never name, or probe, a row another
 * member created. The pair of an id and its seed is kept for the create's replay.
 */

import { CANONICAL_ENTITY_ID_RE, createEntityId } from 'entity-id'

/** Crockford's base 32 in lowercase, the alphabet of an id's segments. */
const ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz'

/** Bytes of the digest a random segment takes: 80 bits, 16 characters of 5 bits. */
const RANDOM_BYTES = 10

/** `bytes` as base 32, five bits a character, most significant first. */
function base32(bytes: Uint8Array): string {
  let bits = 0
  let value = 0
  let text = ''

  for (const byte of bytes) {
    value = (value << 8) | byte
    bits += 8

    while (bits >= 5) {
      bits -= 5
      text += ALPHABET[(value >>> bits) & 31]
    }
  }

  return text
}

/** The random segment of an id `creator` minted from `seed`: 16 characters of the id alphabet. */
export async function boundRandomOf(creator: string, seed: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(`${creator}:${seed}`),
  )

  return base32(new Uint8Array(digest, 0, RANDOM_BYTES))
}

/** The id of prefix `prefix` that `creator` minted from `seed` at time segment `time`. */
export async function boundIdOf(
  prefix: string,
  creator: string,
  seed: string,
  time: string,
): Promise<string> {
  return `${prefix}_${await boundRandomOf(creator, seed)}.${time}`
}

/** A fresh id of prefix `prefix` bound to `creator`, with the seed it was minted from. */
export async function allocateBoundId(
  prefix: string,
  creator: string,
): Promise<{ readonly id: string; readonly seed: string }> {
  const seed = crypto.randomUUID()
  const fresh = createEntityId(prefix)
  const time = fresh.slice(fresh.indexOf('.') + 1)

  return { id: await boundIdOf(prefix, creator, seed, time), seed }
}

/**
 * Whether `id` is an id of prefix `prefix` that `creator` minted from `seed`, in its canonical
 * lowercase form; its time segment is its own.
 */
export async function isBoundId(
  id: string,
  prefix: string,
  creator: string,
  seed: string,
): Promise<boolean> {
  if (!CANONICAL_ENTITY_ID_RE.test(id)) {
    return false
  }

  return id === (await boundIdOf(prefix, creator, seed, id.slice(id.indexOf('.') + 1)))
}
