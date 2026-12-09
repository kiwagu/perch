// scenario: organisation/flows/offline-notes-catch-up

import { generate } from '../../support/data'
import { appReady, expect, pageLoads, signUp, syncSays, test } from '../../support/fixtures'
import { BACK_ONLINE_MS, SyncNetwork } from '../../support/network'
import { acceptOnOrg, createOrganisation, inviteEmail, noteItem } from '../../support/organisation'

test.describe('A member back online holds exactly the current notes', { tag: '@full' }, () => {
  test('A note deleted and a note added while device B was offline reach it when it comes back', async ({
    page,
    anotherAccount,
  }) => {
    const data = {
      key: generate.tenantKey(),
      name: generate.organisationName(),
      keptNoteByA: generate.noteText(),
      deletedNoteByA: generate.noteText(),
      newNoteByA: generate.noteText(),
    }
    const userB = anotherAccount.account
    const notesOf = (device: typeof page) =>
      device.getByTestId('organisation.notes.list').getByTestId('organisation.notes.text-cell')
    /** The texts of the notes `device` shows, sorted: the scenario names which, not their order. */
    const shownOn = async (device: typeof page) =>
      [...(await notesOf(device).allTextContents())].sort()
    const sorted = (...texts: readonly string[]) => [...texts].sort()

    const { deviceB, network } =
      await test.step('1. On device B, sign up as user B, open the link of its [mail:sign-up] and wait for [screen:user.profile]', async () => {
        // The sync socket is routed before device B opens the app, so the test can drop it.
        const network = await SyncNetwork.attach(await anotherAccount.open())
        const b = await anotherAccount.signUp()

        await expect(b.getByTestId('user.profile.heading')).toHaveText(userB.name)

        return { deviceB: b, network }
      })

    await test.step('2. On device A, sign up as user A, open the link of its [mail:sign-up], open [screen:organisation], enter the key and the name into [organisation.create.key-input] and [organisation.create.name-input] and click [organisation.create.submit-button]', async () => {
      await signUp(page)
      await page.getByTestId('app-shell.nav.organisation-link').click()
      await createOrganisation(page, data)
    })

    await test.step('3. On device A, add the kept note by A and the deleted note by A with [organisation.notes.new-textarea] and [organisation.notes.add-button], then invite user B with [organisation.invite.email-input] and [organisation.invite.submit-button]', async () => {
      for (const [index, text] of [data.keptNoteByA, data.deletedNoteByA].entries()) {
        await page.getByTestId('organisation.notes.new-textarea').fill(text)
        await page.getByTestId('organisation.notes.add-button').click()
        await expect(notesOf(page)).toHaveCount(index + 1)
      }
      await inviteEmail(page, userB.email)
    })

    await test.step("4. On device B, open [screen:organisation] and click [organisation.received.accept-button] on the organisation's [organisation.received.item]", async () => {
      await acceptOnOrg(deviceB, data.name)
      // Expected: After step 4 device B shows the kept note by A and the deleted note by A in
      //   [organisation.notes.list]
      await expect
        .poll(() => shownOn(deviceB), { timeout: 10_000 })
        .toEqual(sorted(data.keptNoteByA, data.deletedNoteByA))
    })
    // Full page loads of device B from here: what changed offline must reach it without one.
    const loadsOfB = pageLoads(deviceB)

    await test.step("5. Take device B's browser offline", async () => {
      await network.goOffline()
    })

    await test.step('6. On device A, click [organisation.notes.delete-button] on the deleted note by A and confirm with [app-shell.confirmation.confirm-button], then add the new note by A with [organisation.notes.new-textarea] and [organisation.notes.add-button]', async () => {
      await noteItem(page, data.deletedNoteByA)
        .getByTestId('organisation.notes.delete-button')
        .click()
      await page.getByTestId('app-shell.confirmation.confirm-button').click()
      await expect(notesOf(page)).toHaveText([data.keptNoteByA])
      await page.getByTestId('organisation.notes.new-textarea').fill(data.newNoteByA)
      await page.getByTestId('organisation.notes.add-button').click()
      await expect(notesOf(page)).toHaveText([data.keptNoteByA, data.newNoteByA])
      // Expected: After step 6 device B still shows both, and its [app-shell.sync-message]
      //   carries [code:offline]
      await syncSays(deviceB, 'offline')
      expect(await shownOn(deviceB)).toEqual(sorted(data.keptNoteByA, data.deletedNoteByA))
    })

    await test.step("7. Bring device B's browser back online", async () => {
      await network.goOnline()
      // Expected: After step 7 device B's [app-shell.sync-message] carries [code:synced], and
      //   device B shows the kept note by A and the new note by A in [organisation.notes.list] and
      //   not the deleted note by A, without a reload
      await syncSays(deviceB, 'synced', BACK_ONLINE_MS)
      await expect
        .poll(() => shownOn(deviceB), { timeout: 10_000 })
        .toEqual(sorted(data.keptNoteByA, data.newNoteByA))
      expect(loadsOfB(), 'pages device B loaded since it went offline').toBe(0)
    })

    await test.step('8. On device B, reload [screen:organisation]', async () => {
      await deviceB.reload()
      await appReady(deviceB)
    })

    // Expected:
    // - After step 8 device B shows the same two notes
    await expect
      .poll(() => shownOn(deviceB), { timeout: 10_000 })
      .toEqual(sorted(data.keptNoteByA, data.newNoteByA))
  })
})
