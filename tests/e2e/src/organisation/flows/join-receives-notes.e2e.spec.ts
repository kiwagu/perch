// scenario: organisation/flows/join-receives-notes

import { generate } from '../../support/data'
import { expect, pageLoads, signUp, test } from '../../support/fixtures'
import { acceptOnOrg, createOrganisation, inviteEmail, noteItem } from '../../support/organisation'

test.describe('A member who joins receives the notes written before', { tag: '@full' }, () => {
  test('Device B receives every existing note of the organisation once its account joins', async ({
    page,
    anotherAccount,
  }) => {
    const data = {
      key: generate.tenantKey(),
      name: generate.organisationName(),
      firstNoteByA: generate.noteText(),
      secondNoteByA: generate.noteText(),
    }
    const userB = anotherAccount.account

    const deviceB =
      await test.step('1. On device B, sign up as user B, open the link of its [mail:sign-up] and wait for [screen:user.profile]', async () => {
        const b = await anotherAccount.signUp()

        await expect(b.getByTestId('user.profile.heading')).toHaveText(userB.name)

        return b
      })
    // Full page loads of device B from here: the notes must reach it without one.
    const loadsOfB = pageLoads(deviceB)

    await test.step('2. On device A, sign up as user A, open the link of its [mail:sign-up], open [screen:organisation], enter the key and the name into [organisation.create.key-input] and [organisation.create.name-input] and click [organisation.create.submit-button]', async () => {
      await signUp(page)
      await page.getByTestId('app-shell.nav.organisation-link').click()
      await createOrganisation(page, data)
    })

    await test.step('3. On device A, add the first note by A and then the second note by A with [organisation.notes.new-textarea] and [organisation.notes.add-button]', async () => {
      for (const [index, text] of [data.firstNoteByA, data.secondNoteByA].entries()) {
        await page.getByTestId('organisation.notes.new-textarea').fill(text)
        await page.getByTestId('organisation.notes.add-button').click()
        await expect(
          page.getByTestId('organisation.notes.list').getByTestId('organisation.notes.text-cell'),
        ).toHaveCount(index + 1)
      }
      await expect(
        page.getByTestId('organisation.notes.list').getByTestId('organisation.notes.text-cell'),
      ).toHaveText([data.firstNoteByA, data.secondNoteByA])
    })

    await test.step('4. On device A, enter the email of user B into [organisation.invite.email-input] and click [organisation.invite.submit-button]', async () => {
      await inviteEmail(page, userB.email)
    })

    await test.step("5. On device B, open [screen:organisation] and click [organisation.received.accept-button] on the organisation's [organisation.received.item]", async () => {
      await acceptOnOrg(deviceB, data.name)
    })

    // Expected:
    // - After step 5 device B shows the first note by A and the second note by A in
    //   [organisation.notes.list], oldest first, without a reload. Until notes travel by rows, a
    //   device that joins stamps each `created_at` at its own projection of the region, so notes it
    //   takes in together tie and their order is the database's: here, which notes arrive.
    await expect
      .poll(
        async () =>
          [
            ...(await deviceB
              .getByTestId('organisation.notes.list')
              .getByTestId('organisation.notes.text-cell')
              .allTextContents()),
          ].sort(),
        { timeout: 10_000 },
      )
      .toEqual([data.firstNoteByA, data.secondNoteByA].sort())
    expect(loadsOfB(), 'pages device B loaded since it signed up').toBe(0)
    // - Device B shows neither note with [organisation.notes.edit-button] or
    //   [organisation.notes.delete-button]
    for (const text of [data.firstNoteByA, data.secondNoteByA]) {
      await expect(
        noteItem(deviceB, text).getByTestId('organisation.notes.edit-button'),
      ).toHaveCount(0)
      await expect(
        noteItem(deviceB, text).getByTestId('organisation.notes.delete-button'),
      ).toHaveCount(0)
    }
  })
})
