// scenario: device/flows/device-limit-place-freed

import { CONTRACT_ROUTES } from '@workspace/kernel'

import { generate } from '../../support/data'
import {
  DEVICE_LIMIT,
  DEVICE_LIMIT_TIMEOUT_MS,
  deviceLimitDialog,
  expectDeviceCSignedOut,
  signInDevicesCOnward,
  submitSignIn,
} from '../../support/device-limit'
import { expect, expectPathname, signUp, syncSays, test } from '../../support/fixtures'

test.describe('Confirm a sign-in past the device limit once a place freed', {
  tag: '@full',
}, () => {
  test("A sign-in confirmed after one of the account's devices was signed out meanwhile signs no other device out", async ({
    page,
    freshDevices,
  }) => {
    // One device more than the limit signs in, each waiting for its sync channel: the budget
    // grows with the limit.
    test.setTimeout(DEVICE_LIMIT_TIMEOUT_MS)

    const data = { ...generate.account(), name: generate.name() }

    await test.step('1. On device A, sign up with the email, the password and the name, open the link of [mail:sign-up] and wait for [app-shell.sync-message] to carry [code:synced] on [screen:user.profile]', async () => {
      await signUp(page, data)
      // Device A is seen at its hello, before its welcome: synced, it is seen before device C signs in.
      await syncSays(page)
    })

    await test.step('2. On devices C onward in turn, sign in with the same account and wait for [app-shell.sync-message] to carry [code:synced] on [screen:user.profile], until the account is signed in on [invariant:device-limit.limit] devices: A and C onward', async () => {
      await signInDevicesCOnward(freshDevices, data, 'device/flows/device-limit-place-freed')
    })

    const deviceB = await freshDevices.open()

    await test.step('3. On device B, open [screen:user.sign-in], enter the email and the password into [user.sign-in.email-input] and [user.sign-in.password-input] and click [user.sign-in.submit-button]', async () => {
      await submitSignIn(deviceB, data)
      // Expected: After step 3 [user.sign-in.device-limit-dialog] carries [code:device-limit]
      await expect(deviceLimitDialog(deviceB)).toBeVisible()
    })

    await test.step("4. On device A, which stays the device seen least recently, follow [app-shell.nav.devices-link] to [screen:device], click [device.list.revoke-button] on device C's [device.list.session-item], the second in sign-in order, confirm with [app-shell.confirmation.confirm-button] and wait for device C's [device.list.session-item] to carry [state:revoked]", async () => {
      // Through the navigation, not a reload: device A stays the device seen least recently.
      await page.getByTestId('app-shell.nav.devices-link').click()
      await expectPathname(page, CONTRACT_ROUTES.device)

      // The list goes by sign-in, the earliest first: device A's (this one), then device C's.
      const items = page.getByTestId('device.list').getByTestId('device.list.session-item')
      const deviceCItem = items.nth(1)

      await expect(items).toHaveCount(DEVICE_LIMIT)
      await expect(items.nth(0)).toHaveAttribute('data-state', 'current')
      await deviceCItem.getByTestId('device.list.revoke-button').click()
      await page.getByTestId('app-shell.confirmation.confirm-button').click()
      await expect(deviceCItem).toHaveAttribute('data-state', 'revoked')
    })

    await test.step('5. On device B, click [user.sign-in.device-limit-dialog.confirm-button]', async () => {
      await deviceB.getByTestId('user.sign-in.device-limit-dialog.confirm-button').click()
      // Expected: After step 5 device B is on [screen:user.profile]
      await expectPathname(deviceB, CONTRACT_ROUTES['user.profile'])
    })

    await test.step('6. On device B, open [screen:device]', async () => {
      await deviceB.getByTestId('app-shell.nav.devices-link').click()
      await expectPathname(deviceB, CONTRACT_ROUTES.device)
      // Expected: After step 6 [device.list] holds one [device.list.session-item] more than
      //   [invariant:device-limit.limit]: device B's in [state:current], device C's, the second in
      //   sign-in order, in [state:revoked], and device A's and every other device's in neither, and
      //   device A still shows [app-shell.nav]
      await expectDeviceCSignedOut(deviceB)
      await expect(page.getByTestId('app-shell.nav')).toBeVisible()
    })
  })
})
