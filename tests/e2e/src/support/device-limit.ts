/**
 * An account at its limit of devices, and what a sign-in past it shows. The gateway keeps an
 * account signed in on as many devices at once as the contract's `device-limit` says, so a test
 * signs device A up and devices C onward in, in turn, before device B signs in past the limit. How
 * many browsers that step signs in is the engine's reading of the step's count (`sizingBrowsersIn`):
 * every device the count covers but device A, which signed up before it; never a number of the
 * test. The devices page lists the devices the earliest
 * signed in first: device A, then C onward, then B.
 */

import type { Locator, Page } from '@playwright/test'

import { CONTRACT_INVARIANTS, CONTRACT_ROUTES } from '@workspace/kernel'
import type { SeedAccount } from '@workspace/seed/catalog'

import { sizingBrowsersIn } from './cast-group'
import { appReady, expect, type FreshDevices, signIn, syncSays } from './fixtures'
import { SyncNetwork } from './network'

/** The most devices one account may be signed in on at once, as the contract states it. */
export const DEVICE_LIMIT = CONTRACT_INVARIANTS['device-limit'].limit

/**
 * The budget of a test that signs in one device more than the limit, each waiting for its sync
 * channel before the next: Playwright's default 30 seconds for the steps around them, and 6
 * seconds per device (about 1.6 seconds each alone on the dev host when last measured; other runs
 * load it), so the budget follows the contract's limit.
 */
export const DEVICE_LIMIT_TIMEOUT_MS = 30_000 + (DEVICE_LIMIT + 1) * 6_000

/** Device C, the first of devices C onward, and its network, which the test may take offline. */
export interface DeviceC {
  readonly page: Page
  readonly network: SyncNetwork
}

/**
 * Signs `account` in on devices C onward of the scenario `id` in turn, each through the sign-in
 * page and synced on `user.profile` before the next: device C, then the others the sizing step's
 * count covers, as many as the engine reads once device A has signed up (`sizingBrowsersIn`, which
 * also holds the count to cover device C and to name no other device alone but A), so that with
 * device A the account is at its limit of devices. Device C's sync socket goes through
 * the test from the start, so the test can take it offline.
 */
export async function signInDevicesCOnward(
  devices: FreshDevices,
  account: SeedAccount,
  id: string,
): Promise<DeviceC> {
  const browsers = sizingBrowsersIn(id, { before: ['A'], named: ['C'] })
  const page = await devices.open()
  const network = await SyncNetwork.attach(page)

  await signIn(page, account)
  await syncSays(page)

  for (let signedIn = 1; signedIn < browsers; signedIn += 1) {
    const device = await devices.open()

    await signIn(device, account)
    await syncSays(device)
  }

  return { page, network }
}

/** Opens the sign-in page and submits `account`, without waiting for what it answers. */
export async function submitSignIn(page: Page, account: SeedAccount): Promise<void> {
  await page.goto(CONTRACT_ROUTES['user.sign-in'])
  await appReady(page)
  await page.getByTestId('user.sign-in.email-input').fill(account.email)
  await page.getByTestId('user.sign-in.password-input').fill(account.password)
  await page.getByTestId('user.sign-in.submit-button').click()
}

/** The dialog a sign-in past the limit of devices asks in, by its anchor and its code. */
export const deviceLimitDialog = (page: Page): Locator =>
  page.locator('[data-testid="user.sign-in.device-limit-dialog"][data-code="device-limit"]')

/**
 * Holds device B's list of devices once its sign-in past the limit went through: one item more
 * than the limit, device A's first, then those of devices C onward, then B's in `current`; device
 * C's alone is in `revoked`, and device A's and every other device's are in neither state.
 */
export async function expectDeviceCSignedOut(page: Page): Promise<void> {
  const items = page.getByTestId('device.list').getByTestId('device.list.session-item')

  await expect(items).toHaveCount(DEVICE_LIMIT + 1)
  await expect(items.nth(DEVICE_LIMIT)).toHaveAttribute('data-state', 'current')
  await expect(items.nth(1)).toHaveAttribute('data-state', 'revoked')
  await expect(
    page.locator('[data-testid="device.list.session-item"]:not([data-state])'),
  ).toHaveCount(DEVICE_LIMIT - 1)
}
