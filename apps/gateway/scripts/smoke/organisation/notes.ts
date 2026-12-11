/**
 * The smoke's notes, written as a member's device writes them on the row path: a command built
 * from the model's metadata under the member's own peers, sent under its subscription, and
 * answered by the gateway with the sender's rows, then its ack, or with a refusal alone.
 */

import { replicaSchema } from '@workspace/database/replica-schema'
import { baseOfUpsert, type RowRefusalReason, type RowsFrame } from '@workspace/replica/rows'

import { noteCommands } from '../../../src/sync/__fixtures__/note'
import { newRowId, rowCommandOf } from '../rows'
import { check, unwrap } from '../steps'

import type { Member } from './member'

/** Takes `member`'s next `rows` frame into what it holds; answers the frame. */
export async function takeRows(member: Member): Promise<RowsFrame> {
  const frame = await member.device.nextRow('rows')

  for (const upsert of frame.upserts) member.held.set(upsert.id, baseOfUpsert(upsert))
  for (const removal of frame.removals) member.held.delete(removal.id)

  return frame
}

/** Takes the frames of `member`'s subscribe answer, up to its `complete`. */
export async function takeAnswer(member: Member): Promise<void> {
  for (;;) {
    if ((await takeRows(member)).complete) return
  }
}

/**
 * Sends a note by `member` with `text`, in the name of `author` (the member by default), under
 * `peers` (the member's by default); answers its id and the command's `cid`.
 */
export async function sendNote(
  member: Member,
  text: string,
  { author = member.signedIn.identity.id, peers = member.peers } = {},
): Promise<{ readonly id: string; readonly cid: string }> {
  const { id, seed } = await newRowId(replicaSchema, 'note', member.signedIn.identity.id)
  const entry = unwrap(
    rowCommandOf(replicaSchema, noteCommands.create, { id, author, text }, { peers, seed }),
  )

  member.device.rowCommand(member.rows, entry)

  return { id, cid: entry.cid }
}

/**
 * Sends `member`'s rewrite of note `id`, as it holds it, to `text`; answers the command's `cid`.
 * It is built as a client that ignores the row's form would build it (a device refuses to edit a
 * row it holds in the reader's form): the smoke proves what the gateway does with it.
 */
export function sendEdit(member: Member, id: string, text: string): string {
  const held = member.held.get(id)
  const entry = unwrap(
    rowCommandOf(
      replicaSchema,
      noteCommands.update,
      { id, text },
      { peers: member.peers, base: held === undefined ? undefined : { ...held, form: 'writer' } },
    ),
  )

  member.device.rowCommand(member.rows, entry)

  return entry.cid
}

/** Sends `member`'s deletion of note `id`; answers the command's `cid`. */
export function sendDelete(member: Member, id: string): string {
  const entry = unwrap(
    rowCommandOf(
      replicaSchema,
      noteCommands.remove,
      { id },
      { peers: member.peers, base: member.held.get(id) },
    ),
  )

  member.device.rowCommand(member.rows, entry)

  return entry.cid
}

/** Takes the sender's rows of command `cid`, then its ack, which must say `outcome`. */
export async function acked(
  member: Member,
  cid: string,
  outcome: 'written' | 'deleted' = 'written',
): Promise<void> {
  await takeRows(member)

  const ack = await member.device.nextRow('row-ack')

  check(ack.cid === cid && ack.outcome === outcome, `ack of ${ack.cid}: ${ack.outcome}`)
}

/** Takes the refusal of command `cid`; answers its reason. */
export async function refusal(member: Member, cid: string): Promise<RowRefusalReason> {
  const refused = await member.device.nextRow('row-refused')

  check(refused.cid === cid, `refused ${refused.cid ?? 'the subscription'}, not ${cid}`)

  return refused.reason
}
