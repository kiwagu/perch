import { err, ok, type Result } from 'neverthrow'

import { PLATFORM_ROLES, TENANT_ROLES } from '@workspace/kernel'
import { z } from '@workspace/zod'

export const PROTOCOL_VERSION = 10

/**
 * Close codes of the gateway: a message the protocol refuses, a session token it refuses, a
 * region of somebody else, a hello that did not come in time, a sign-out, a device signed out
 * from another device (one device, or every device of the identity), a device signed out
 * because the account's password changed (by a reset link, or on another device), a device
 * signed out because a sign-in on another one went past the account's limit of devices, this one
 * seen least recently, and a device signed out because an operator banned its account.
 */
export const CLOSE = {
  protocol: 4400,
  unauthorized: 4401,
  forbidden: 4403,
  timeout: 4408,
  signedOut: 4000,
  revoked: 4001,
  passwordChanged: 4002,
  deviceLimit: 4003,
  banned: 4004,
} as const

/** The id a device names itself with: the browser's own stable id, minted on first use. */
export const deviceId = z.string().min(1).max(64)

export const MAX_PUSH_UPDATES = 256

function toBase64(bytes: Uint8Array): string {
  let binary = ''

  for (let at = 0; at < bytes.length; at += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000))
  }

  return btoa(binary)
}

function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text)

  return Uint8Array.from(binary, (char) => char.charCodeAt(0))
}

/** Loro bytes travel as base64 text inside JSON messages. */
export const bytes = z.codec(z.base64(), z.instanceof(Uint8Array), {
  decode: fromBase64,
  encode: toBase64,
})

const region = z.string().min(1).max(200)

const head = z.int().nonnegative()

const batch = z.int().positive()

/**
 * `foreign-peer`: the batch brings changes under a Loro peer another identity writes as in the
 * region. `readonly-field`: the batch changes a field of an existing record that devices may
 * not change (the detail names `<record key>.<field>`); the server alone sets such a field.
 */
export const rejectReason = z.enum([
  'malformed',
  'pending-dependencies',
  'foreign-table',
  'foreign-owner',
  'forbidden-action',
  'invalid-record',
  'foreign-peer',
  'readonly-field',
])

export const compactionOutcome = z.enum(['accepted', 'stale', 'beyond-head', 'version-mismatch'])

/** An identity's role in an organisation. */
export const tenantRole = z.enum(TENANT_ROLES)

/**
 * Which membership of an identity in an organisation this is: the instant and the id the
 * directory created it with. A device compares generations for equality only: another one means
 * the membership ended and began again, and what the device kept of the earlier one goes.
 */
export const membershipGeneration = z.object({ at: z.string().min(1), id: z.string().min(1) })

/** An organisation an identity belongs to, its role there and its membership's generation, as the gateway tells a device. */
export const membership = z.object({
  tenant: z.object({ id: z.string(), key: z.string(), name: z.string() }),
  role: tenantRole,
  generation: membershipGeneration,
})

/**
 * The revision of an identity's memberships: the directory advances it with every change of them
 * and reads it with every list, so a device applies a list only when its revision is greater than
 * the last one it applied.
 */
export const membershipRevision = z.int().nonnegative()

/** Every membership of an identity, with the revision read in the same transaction. */
export const membershipList = z.object({
  memberships: z.array(membership),
  revision: membershipRevision,
})

/**
 * What a device that joined an organisation (it created it, or accepted an invitation to it) is
 * answered: the membership it joined with, and every membership of its identity with their
 * revision, read once it joined.
 */
export const membershipJoin = membershipList.extend({ membership })

const regionHead = z.object({ region, head })

export const clientMessage = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('hello'),
    protocol: z.literal(PROTOCOL_VERSION),
    /** The device's session token (the raw token Better Auth's sign-in answered). */
    token: z.string().min(1),
    /** The device saying hello; a hello without it breaks the protocol (4400). */
    device: deviceId,
  }),
  z.object({ type: z.literal('subscribe'), region, vv: bytes.nullable() }),
  z.object({ type: z.literal('pull'), region, vv: bytes }),
  z.object({
    type: z.literal('push'),
    region,
    batch,
    updates: z.array(bytes).min(1).max(MAX_PUSH_UPDATES),
  }),
  z.object({ type: z.literal('probe'), regions: z.array(region).max(64) }),
  z.object({ type: z.literal('compact'), region, covers: head, snapshot: bytes }),
  z.object({ type: z.literal('sign-out'), scope: z.literal('device') }),
])

export const serverMessage = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('welcome'),
    identity: z.string(),
    /** The identity's private region and the region of each organisation it belongs to. */
    regions: z.array(regionHead),
    memberships: z.array(membership),
    revision: membershipRevision,
    /** The account's platform roles (`operator`), read with its session at this hello. */
    roles: z.array(z.enum(PLATFORM_ROLES)),
    time: z.int(),
  }),
  /** The identity's memberships changed: the regions the device may name changed with them. */
  z.object({
    type: z.literal('memberships'),
    memberships: z.array(membership),
    revision: membershipRevision,
  }),
  z.object({ type: z.literal('updates'), region, bytes, head, snapshot: z.boolean() }),
  z.object({ type: z.literal('ack'), region, batch, head, compact: z.boolean() }),
  z.object({ type: z.literal('reject'), region, batch, reason: rejectReason, detail: z.string() }),
  z.object({ type: z.literal('heads'), regions: z.array(regionHead), time: z.int() }),
  z.object({ type: z.literal('compaction'), region, covers: head, outcome: compactionOutcome }),
  z.object({
    type: z.literal('error'),
    code: z.enum(['protocol', 'unauthorized', 'forbidden-region', 'internal']),
    message: z.string(),
  }),
])

export type ClientMessage = z.output<typeof clientMessage>

export type ServerMessage = z.output<typeof serverMessage>

export type RejectReason = z.output<typeof rejectReason>

export type CompactionOutcome = z.output<typeof compactionOutcome>

export type Membership = z.output<typeof membership>

export type MembershipGeneration = z.output<typeof membershipGeneration>

/** Whether two generations name the same membership. */
export function sameGeneration(a: MembershipGeneration, b: MembershipGeneration): boolean {
  return a.at === b.at && a.id === b.id
}

export type MembershipList = z.output<typeof membershipList>

export type MembershipJoin = z.output<typeof membershipJoin>

export type TenantRole = z.output<typeof tenantRole>

export interface ProtocolError {
  readonly code: 'protocol'
  readonly message: string
}

type MessageSchema = typeof clientMessage | typeof serverMessage

export function encodeMessage(schema: typeof clientMessage, message: ClientMessage): string
export function encodeMessage(schema: typeof serverMessage, message: ServerMessage): string
export function encodeMessage(
  schema: MessageSchema,
  message: ClientMessage | ServerMessage,
): string {
  return JSON.stringify(z.encode(schema, message))
}

export function decodeMessage(
  schema: typeof clientMessage,
  text: string,
): Result<ClientMessage, ProtocolError>
export function decodeMessage(
  schema: typeof serverMessage,
  text: string,
): Result<ServerMessage, ProtocolError>
export function decodeMessage(
  schema: z.ZodType<ClientMessage | ServerMessage>,
  text: string,
): Result<ClientMessage | ServerMessage, ProtocolError> {
  let json: unknown

  try {
    json = JSON.parse(text)
  } catch {
    return err({ code: 'protocol', message: 'the message is not JSON' })
  }

  const parsed = schema.safeDecode(json)

  return parsed.success
    ? ok(parsed.data)
    : err({
        code: 'protocol',
        message: parsed.error.issues.map((issue) => issue.message).join('; '),
      })
}
