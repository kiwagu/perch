/**
 * The smoke's refused writes in an organisation's rows: an edit of another member's note, a
 * note in another member's name, and a note under the peers of another member's device, each
 * refused for what it broke; the owner's next note is still acknowledged and delivered.
 */

import { check, step } from '../steps'

import type { Member } from './member'
import { acked, refusal, sendEdit, sendNote, takeRows } from './notes'

/** Where the refused writes run: the owner (an admin), the invited member and the owner's note. */
export interface RefusedWrites {
  readonly owner: Member
  readonly guest: Member
  readonly ownerNoteId: string
}

/** Has the invited member write what the gateway refuses, then the owner write once more. */
export async function refusedWriteSteps({
  owner,
  guest,
  ownerNoteId,
}: RefusedWrites): Promise<void> {
  await step("invited device edited the owner's note: refused as forbidden", async () => {
    const reason = await refusal(guest, sendEdit(guest, ownerNoteId, 'Not mine'))

    check(reason === 'forbidden', `refused as ${reason}`)
  })

  await step("a note in the owner's name is refused: foreign-owner", async () => {
    const { cid } = await sendNote(guest, 'Forged', { author: owner.signedIn.identity.id })
    const reason = await refusal(guest, cid)

    check(reason === 'foreign-owner', `refused as ${reason}`)
  })

  await step("a note under the owner device's peers is refused: forbidden", async () => {
    // A note of the guest's own, which the write rules allow, written as the owner's device.
    const { cid } = await sendNote(guest, 'Under borrowed peers', { peers: owner.peers })
    const reason = await refusal(guest, cid)

    check(reason === 'forbidden', `refused as ${reason}`)
  })

  await step(
    "the owner's next note after it: acknowledged, the invited device received it",
    async () => {
      const { id, cid } = await sendNote(owner, 'Still the admin')

      await acked(owner, cid)
      await takeRows(guest)
      check(
        guest.held.get(id)?.values['text'] === 'Still the admin',
        "the owner's note did not reach the invited device",
      )
    },
  )
}
