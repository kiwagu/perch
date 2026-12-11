import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { replicaSchema } from '@workspace/database/replica-schema'
import { allocateBoundId } from '@workspace/ids'
import { CONTRACT_ROLES, type TenantRole } from '@workspace/kernel'
import type { Membership } from '@workspace/replica/protocol'
import {
  type BaseRow,
  baseOfUpsert,
  type OutboxEntry,
  type RowCommand,
  toRowCommand,
} from '@workspace/replica/rows'

import { noteCommands } from '../__fixtures__/note'
import { answerTo, openRowStand, subscribed, upsertsOf } from '../__fixtures__/row-stand'
import type { SocketDevice } from '../__fixtures__/socket-device'

/**
 * Notes go by rows: the gateway judges each note command by the writer's role in the
 * organisation as the model's rules say (a member edits only its own notes, an admin any note),
 * and after a role change by the new role, once the device subscribed again.
 */

let stand: Awaited<ReturnType<typeof openRowStand>>
let base: typeof stand.base

beforeEach(async () => {
  stand = await openRowStand()
  base = stand.base
})

afterEach(async () => {
  await stand.close()
})

/**
 * The peers `writer` writes under in its tab `tab`: its own, since the gateway refuses a write
 * under a peer another identity wrote with.
 */
const peersOf = (writer: string, tab = 0) => {
  const peer = String(
    1000 * (tab + 1) + [...writer].reduce((sum, char) => sum + char.charCodeAt(0), 0),
  )

  return { stamp: peer, documentOf: () => peer }
}

/** `entry` as a command of `membership`'s organisation under `sub`, named `cid`. */
function sent(
  entry: OutboxEntry,
  membership: Membership | undefined,
  { sub, cid }: { readonly sub: string; readonly cid: string },
): RowCommand {
  return {
    type: 'row-command',
    region: `tenant:${membership?.tenant.key ?? 'acme'}`,
    generation: membership?.generation ?? expect.unreachable('a membership'),
    sub,
    ...entry,
    sets: [...entry.sets],
    documents: [...entry.documents],
    cid,
  }
}

/** A create of a note by `author` with `text`, under a fresh id bound to it. */
async function noteBy(
  author: string,
  membership: Membership | undefined,
  text: string,
  names: { readonly sub: string; readonly cid: string },
): Promise<{ readonly id: string; readonly command: RowCommand }> {
  const { id, seed } = await allocateBoundId('nte', author)
  const entry = toRowCommand({
    command: noteCommands.create,
    params: { id, author, text },
    meta: { seed },
    schema: replicaSchema,
    local: { base: undefined, pending: [] },
    peers: peersOf(author),
  })._unsafeUnwrap()

  return { id, command: sent(entry, membership, names) }
}

/**
 * A rewrite by `writer`, in its tab `tab`, of the note `held` as its device holds it to `text`,
 * built as a client that ignores the row's form would build it: a device refuses to edit a row it
 * holds in the reader's form, and the gateway's judgement is what these specs prove.
 */
function editOf(
  writer: string,
  held: BaseRow,
  membership: Membership | undefined,
  text: string,
  names: { readonly sub: string; readonly cid: string; readonly tab?: number },
): RowCommand {
  const entry = toRowCommand({
    command: noteCommands.update,
    params: { id: held.id, text },
    meta: {},
    schema: replicaSchema,
    local: { base: { ...held, form: 'writer' }, pending: [] },
    peers: peersOf(writer, names.tab),
  })._unsafeUnwrap()

  return sent(entry, membership, names)
}

/** Note `id` as `device` holds it: the last upsert of it that the device received. */
function heldNote(device: SocketDevice, id: string): BaseRow {
  return baseOfUpsert(
    upsertsOf(device.rows).findLast((row) => row.table === 'note' && row.id === id) ??
      expect.unreachable(`no row of note ${id}`),
  )
}

/** `device`'s answer to command `cid`. */
const answered = (device: SocketDevice, cid: string) =>
  device.until(() => answerTo(device.rows, cid))

async function setBobsRole(role: TenantRole): Promise<void> {
  ;(
    await base.root.organisations.setRole({
      actor: base.ann.identity.id,
      key: 'acme',
      identity: base.bob.identity.id,
      role,
    })
  )._unsafeUnwrap()
}

/** Waits for the frame that ends `device`'s subscription `sub`, then subscribes again as `next`. */
async function resubscribed(
  device: SocketDevice,
  membership: Membership | undefined,
  sub: string,
  next: string,
): Promise<void> {
  await device.until(() =>
    device.rows.find(
      (message) =>
        message.type === 'row-refused' && message.sub === sub && message.cid === undefined,
    ),
  )
  await subscribed(device, membership, next)
}

describe('notes by rows', () => {
  it("refuses a member's edit of another member's note as forbidden and acknowledges the admin's edit of a member's note", async () => {
    await base.founded()
    await base.invited()

    const ann = await stand.connect(base.ann)
    const bob = await stand.connect(base.bob)
    const first = { sub: 'sub-1' }

    await subscribed(ann.device, ann.acme)
    await subscribed(bob.device, bob.acme)

    const annsNote = await noteBy(base.ann.identity.id, ann.acme, 'from ann', {
      ...first,
      cid: 'ann-1',
    })
    const bobsNote = await noteBy(base.bob.identity.id, bob.acme, 'from bob', {
      ...first,
      cid: 'bob-1',
    })

    ann.device.sendRow(annsNote.command)
    bob.device.sendRow(bobsNote.command)
    expect(await answered(ann.device, 'ann-1')).toMatchObject({ type: 'row-ack' })
    expect(await answered(bob.device, 'bob-1')).toMatchObject({ type: 'row-ack' })

    // Each device holds the other's note once it was fanned out: the member plain, the admin as a writer.
    await bob.device.until(() => upsertsOf(bob.device.rows).find(({ id }) => id === annsNote.id))
    await ann.device.until(() => upsertsOf(ann.device.rows).find(({ id }) => id === bobsNote.id))
    bob.device.sendRow(
      editOf(base.bob.identity.id, heldNote(bob.device, annsNote.id), bob.acme, 'mine now', {
        ...first,
        cid: 'bob-2',
      }),
    )
    ann.device.sendRow(
      editOf(base.ann.identity.id, heldNote(ann.device, bobsNote.id), ann.acme, 'edited by ann', {
        ...first,
        cid: 'ann-2',
      }),
    )

    expect(await answered(bob.device, 'bob-2')).toMatchObject({
      type: 'row-refused',
      reason: 'forbidden',
    })
    expect(await answered(ann.device, 'ann-2')).toMatchObject({
      type: 'row-ack',
      outcome: 'written',
    })
  })

  it("judges a device's next note command by its new role: a promoted member's edit of another's note is acknowledged, a demoted one's refused", async () => {
    await base.founded()
    await base.invited()

    const ann = await stand.connect(base.ann)
    const bob = await stand.connect(base.bob)

    await subscribed(ann.device, ann.acme)
    await subscribed(bob.device, bob.acme)

    const annsNote = await noteBy(base.ann.identity.id, ann.acme, 'from ann', {
      sub: 'sub-1',
      cid: 'ann-1',
    })

    ann.device.sendRow(annsNote.command)
    expect(await answered(ann.device, 'ann-1')).toMatchObject({ type: 'row-ack' })

    await setBobsRole(CONTRACT_ROLES.admin)
    await resubscribed(bob.device, bob.acme, 'sub-1', 'sub-2')
    expect(heldNote(bob.device, annsNote.id).form).toBe('writer')
    bob.device.sendRow(
      editOf(base.bob.identity.id, heldNote(bob.device, annsNote.id), bob.acme, 'as an admin', {
        sub: 'sub-2',
        cid: 'bob-1',
      }),
    )
    expect(await answered(bob.device, 'bob-1')).toMatchObject({ type: 'row-ack' })

    await setBobsRole(CONTRACT_ROLES.member)
    await resubscribed(bob.device, bob.acme, 'sub-2', 'sub-3')
    // From another tab: ops of a peer the note already holds would be no change, acked unwritten.
    bob.device.sendRow(
      editOf(
        base.bob.identity.id,
        heldNote(bob.device, annsNote.id),
        bob.acme,
        'as a member again',
        {
          sub: 'sub-3',
          cid: 'bob-2',
          tab: 1,
        },
      ),
    )
    expect(await answered(bob.device, 'bob-2')).toMatchObject({
      type: 'row-refused',
      reason: 'forbidden',
    })
  })
})
