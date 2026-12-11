// scenario: organisation/flows/offline-note-merge

import type { Page } from '@playwright/test'

import { generate } from '../../support/data'
import { expect, pageLoads, signIn, signUp, syncSays, test } from '../../support/fixtures'
import { BACK_ONLINE_MS, SyncNetwork } from '../../support/network'
import { createOrganisation, noteItem } from '../../support/organisation'

/** The texts of the notes `device` shows, oldest first. */
const notesOf = (device: Page) =>
  device.getByTestId('organisation.notes.list').getByTestId('organisation.notes.text-cell')

/** Edits the note shown with `text` on `device` so that it reads `edited`. */
async function editNote(device: Page, text: string, edited: string): Promise<void> {
  await noteItem(device, text).getByTestId('organisation.notes.edit-button').click()
  await device.getByTestId('organisation.notes.edit-textarea').fill(edited)
  await device.getByTestId('organisation.notes.save-button').click()
  await expect(notesOf(device)).toHaveText([edited])
}

test.describe('Two devices of one author edit a note offline and keep both edits', {
  tag: '@full',
}, () => {
  test('Text added to one note on two offline devices of its author survives on both', async ({
    page,
    freshDevice,
  }) => {
    const data = {
      key: generate.tenantKey(),
      name: generate.organisationName(),
      note: generate.noteText(),
      wordsAddedOnDeviceA: generate.noteText(),
      wordsAddedOnDeviceB: generate.noteText(),
    }
    const editedOnA = `${data.wordsAddedOnDeviceA} ${data.note}`
    const editedOnB = `${data.note} ${data.wordsAddedOnDeviceB}`
    const merged = `${data.wordsAddedOnDeviceA} ${data.note} ${data.wordsAddedOnDeviceB}`

    const { userA, networkA } =
      await test.step('1. On device A, sign up as user A, open the link of its [mail:sign-up], open [screen:organisation], enter the key and the name into [organisation.create.key-input] and [organisation.create.name-input] and click [organisation.create.submit-button]', async () => {
        // The sync socket is routed before device A opens the app, so the test can drop it.
        const network = await SyncNetwork.attach(page)
        const account = await signUp(page)

        await page.getByTestId('app-shell.nav.organisation-link').click()
        await createOrganisation(page, data)

        return { userA: account, networkA: network }
      })

    await test.step('2. On device A, enter the note into [organisation.notes.new-textarea] and click [organisation.notes.add-button]', async () => {
      await page.getByTestId('organisation.notes.new-textarea').fill(data.note)
      await page.getByTestId('organisation.notes.add-button').click()
      await expect(notesOf(page)).toHaveText([data.note])
    })

    const { deviceB, networkB } =
      await test.step('3. On device B, sign in with the same account, wait for [screen:user.profile] and open [screen:organisation]', async () => {
        const b = await freshDevice.open()
        const network = await SyncNetwork.attach(b)

        await signIn(b, userA)
        await expect(b.getByTestId('user.profile.heading')).toHaveText(userA.name)
        await b.getByTestId('app-shell.nav.organisation-link').click()
        // Expected: After step 3 device B shows the note in [organisation.notes.list]
        await expect(notesOf(b)).toHaveText([data.note], { timeout: 10_000 })

        return { deviceB: b, networkB: network }
      })
    // Full page loads of both devices from here: the merge must reach each without one.
    const loadsOfA = pageLoads(page)
    const loadsOfB = pageLoads(deviceB)

    await test.step("4. Take device A's browser and device B's browser offline", async () => {
      await networkA.goOffline()
      await networkB.goOffline()
    })

    await test.step('5. On device A, click [organisation.notes.edit-button] on the note, put the words added on device A before its text in [organisation.notes.edit-textarea] and click [organisation.notes.save-button]', async () => {
      await editNote(page, data.note, editedOnA)
    })

    await test.step('6. On device B, click [organisation.notes.edit-button] on the note, put the words added on device B after its text in [organisation.notes.edit-textarea] and click [organisation.notes.save-button]', async () => {
      await editNote(deviceB, data.note, editedOnB)
      // Expected: After step 6 each device shows only its own words with the note, and the
      //   [app-shell.sync-message] of each carries [code:offline]
      await expect(notesOf(page)).toHaveText([editedOnA])
      await expect(notesOf(deviceB)).toHaveText([editedOnB])
      await syncSays(page, 'offline')
      await syncSays(deviceB, 'offline')
    })

    await test.step("7. Bring device A's browser and device B's browser back online", async () => {
      await networkA.goOnline()
      await networkB.goOnline()
    })

    // Expected:
    // - After step 7 the [app-shell.sync-message] of each device carries [code:synced], and both
    //   devices show one note holding the words added on device A, the note and the words added on
    //   device B, in that order, without a reload
    for (const device of [page, deviceB]) {
      await syncSays(device, 'synced', BACK_ONLINE_MS)
      await expect(notesOf(device)).toHaveText([merged], { timeout: 10_000 })
    }
    expect(loadsOfA(), 'pages device A loaded since it went offline').toBe(0)
    expect(loadsOfB(), 'pages device B loaded since it went offline').toBe(0)
  })
})
