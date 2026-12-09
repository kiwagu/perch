// scenario: console/base/reset-two-factor

import { CONTRACT_ROUTES } from '@workspace/kernel'

import { openAccount, openUsers, signUpOperator } from '../../support/console'
import { generate } from '../../support/data'
import {
  expect,
  expectPathname,
  notice,
  signInNotice,
  signUp,
  test,
  toast,
} from '../../support/fixtures'
import { mailbox } from '../../support/mailbox'
import { nextDeclaredNotice } from '../../support/notice-contract'
import {
  codeDialog,
  expectTwoFactorRead,
  submitCode,
  submitCredentials,
  turnSecondFactorOn,
} from '../../support/second-factor'
import { watchShown } from '../../support/shown'
import { totpFor } from '../../support/totp'
import { addVirtualAuthenticator } from '../../support/virtual-authenticator'

test.describe("Reset an account's second factor", { tag: '@full' }, () => {
  test("The operator resets the second factor of an account that lost it: all its devices are signed out and its email told, none of its passkeys signs in, its password alone signs it in, its settings show no second factor, and the operator's own is refused", async ({
    page,
    freshDevices,
  }) => {
    // Three accounts' devices sign up or in, each waiting for its sync channel, and two of them
    // make passkeys through their authenticators.
    // Each mail it waits for goes out at the worker's next poll, up to 5 seconds later.
    test.slow()

    const data = {
      operatorEmail: generate.operatorEmail(),
      operatorName: generate.operatorName(),
      email: generate.email(),
      password: generate.password(),
      name: generate.name(),
    }
    const account = { ...generate.account(), email: data.email, password: data.password }
    const badge = page.getByTestId('console.account.two-factor-badge')
    const resetButton = page.getByTestId('console.account.two-factor.remove-button')

    await test.step("1. On device A, sign up with the operator email, the password and the operator name, open the link of [mail:sign-up] and wait for [screen:user.profile]; then the host's command grants device A's account the operator role, as an operator is appointed, and device A reloads the page", async () => {
      await signUpOperator(page, {
        ...generate.account(),
        email: data.operatorEmail,
        password: data.password,
        name: data.operatorName,
      })
    })

    const deviceB =
      await test.step('2. On device B, sign up with the email, the password and the name, open the link of [mail:sign-up], click [app-shell.nav.settings-link] and click [user.settings.passkeys.add-button]', async () => {
        const b = await freshDevices.open()

        // B's authenticator makes passkeys, unlocks them at once and keeps them until the
        // browser closes, whatever the account does with them.
        await addVirtualAuthenticator(b)
        await signUp(b, { ...account, name: data.name })
        await b.getByTestId('app-shell.nav.settings-link').click()
        await expect(b.getByTestId('user.settings.passkeys.list')).toHaveAttribute(
          'data-state',
          'empty',
        )
        await b.getByTestId('user.settings.passkeys.add-button').click()
        await expect(b.getByTestId('user.settings.passkeys.passkey-item')).toHaveCount(1)

        return b
      })

    const { key } =
      await test.step('3. On device B, enter the password into [user.settings.two-factor.password-input], click [user.settings.two-factor.enable-button], enter the code an authenticator app shows now for the key in [user.settings.two-factor.key-cell] into [user.settings.two-factor.code-input], click [user.settings.two-factor.confirm-button] and click [user.settings.two-factor.hide-codes-button]', async () => {
        const on = await turnSecondFactorOn(deviceB, data.password)

        await deviceB.getByTestId('user.settings.two-factor.hide-codes-button').click()
        // Device B's sync channel is up, so it hears the reset's sign-out at once.
        await expect(deviceB.locator('html')).toHaveAttribute('data-sync-channel', 'up', {
          timeout: 10_000,
        })

        return on
      })

    const deviceC =
      await test.step('4. On device C, open [screen:user.sign-in], enter the email and the password into [user.sign-in.email-input] and [user.sign-in.password-input], click [user.sign-in.submit-button], enter the code the authenticator app shows now for the key of step 3 into [user.sign-in.code.code-input], click [user.sign-in.code.dialog.confirm-button], click [app-shell.nav.settings-link] and click [user.settings.passkeys.add-button]', async () => {
        const c = await freshDevices.open()

        await addVirtualAuthenticator(c)
        await c.goto(CONTRACT_ROUTES['user.sign-in'])
        await submitCredentials(c, account)
        await expect(codeDialog(c)).toHaveAttribute('data-code', 'code-required')
        await submitCode(c, await totpFor(key))
        await expect(notice(c, 'welcome')).toBeVisible({ timeout: 15_000 })
        await c.getByTestId('app-shell.nav.settings-link').click()
        await expect(c.getByTestId('user.settings.passkeys.passkey-item')).toHaveCount(1)
        await c.getByTestId('user.settings.passkeys.add-button').click()
        // Expected: After step 4 [user.settings.passkeys.list] on device C holds two
        //   [user.settings.passkeys.passkey-item], one made on each browser
        await expect(c.getByTestId('user.settings.passkeys.passkey-item')).toHaveCount(2)
        await expect(c.locator('html')).toHaveAttribute('data-sync-channel', 'up', {
          timeout: 10_000,
        })

        return c
      })

    await test.step("5. On device A, open [screen:console.users], enter the email into [console.users.search-input], click [console.users.search-button] and click [console.users.list.open-link] on the account's [console.users.list.account-item]", async () => {
      await openUsers(page)
      await openAccount(page, data.email)
      // Expected: After step 5 [console.account.two-factor-badge] shows on device A, and so does
      //   [console.account.two-factor.remove-button]
      await expect(badge).toBeVisible()
      await expect(resetButton).toBeVisible()
    })

    await test.step('6. On device A, click [console.account.two-factor.remove-button] and confirm with [app-shell.confirmation.confirm-button]', async () => {
      // The email's mails before the reset: the sign-up's, which the notice follows.
      const seen = await mailbox.count(data.email)

      await resetButton.click()
      await expect(page.getByTestId('app-shell.confirmation')).toHaveAttribute(
        'data-code',
        'accounts-remove-two-factor',
      )
      await page.getByTestId('app-shell.confirmation.confirm-button').click()
      // Expected: After step 6 [app-shell.toast] carries [code:two-factor-removed] on device A, the
      //   card stays, and neither [console.account.two-factor-badge] nor
      //   [console.account.two-factor.remove-button] shows; within 5 seconds devices B and C are
      //   both on [screen:user.sign-in], where [user.sign-in.notice-message] carries
      //   [code:signed-out-elsewhere]; [notice:accounts.remove-two-factor.two-factor-removed]
      //   reaches the email, its link leading to [screen:user.forgot-password]
      await Promise.all([
        (async () => {
          await expect(toast(page, 'two-factor-removed')).toBeVisible()
          await expectPathname(page, CONTRACT_ROUTES['console.account'])
          await expect(page.getByTestId('console.account.section')).toHaveAttribute(
            'data-state',
            'ready',
          )
          await expect(badge).toHaveCount(0)
          await expect(resetButton).toHaveCount(0)
        })(),
        ...[deviceB, deviceC].flatMap((device) => [
          expectPathname(device, CONTRACT_ROUTES['user.sign-in'], 5_000),
          expect(signInNotice(device, 'signed-out-elsewhere')).toBeVisible({ timeout: 5_000 }),
        ]),
      ])
      // In the account's language, to its email, its link the declared screen's.
      await nextDeclaredNotice(
        'accounts.remove-two-factor.two-factor-removed',
        { params: {}, account: { email: data.email, language: 'en' } },
        seen,
      )
    })

    await test.step('7. On device B, wait for [screen:user.sign-in] and click [user.sign-in.passkey-button]', async () => {
      await expectPathname(deviceB, CONTRACT_ROUTES['user.sign-in'])
      await deviceB.getByTestId('user.sign-in.passkey-button').click()
      // Expected: After step 7 the authenticator offers the passkey it still keeps,
      //   [user.sign-in.error] carries [code:passkey-unknown] on device B, and the URL is still
      //   [screen:user.sign-in]
      await expect(deviceB.getByTestId('user.sign-in.error')).toHaveAttribute(
        'data-code',
        'passkey-unknown',
      )
      await expectPathname(deviceB, CONTRACT_ROUTES['user.sign-in'])
    })

    await test.step('8. On device C, wait for [screen:user.sign-in] and click [user.sign-in.passkey-button]', async () => {
      await expectPathname(deviceC, CONTRACT_ROUTES['user.sign-in'])
      await deviceC.getByTestId('user.sign-in.passkey-button').click()
      // Expected: After step 8 the same holds on device C: the reset removed both passkeys
      await expect(deviceC.getByTestId('user.sign-in.error')).toHaveAttribute(
        'data-code',
        'passkey-unknown',
      )
      await expectPathname(deviceC, CONTRACT_ROUTES['user.sign-in'])
    })

    await test.step('9. On device B, enter the email and the password into [user.sign-in.email-input] and [user.sign-in.password-input] and click [user.sign-in.submit-button]', async () => {
      const codeDialogShown = await watchShown(deviceB, '[data-testid="user.sign-in.code.dialog"]')

      await submitCredentials(deviceB, account)
      // Expected: After step 9 device B is on [screen:user.profile], [app-shell.notice-message]
      //   carries [code:welcome], and [user.sign-in.code.dialog] never showed: the password alone
      //   signs the account in
      await expect(notice(deviceB, 'welcome')).toBeVisible({ timeout: 15_000 })
      await expectPathname(deviceB, CONTRACT_ROUTES['user.profile'])
      expect(await codeDialogShown(), 'the code dialog never showed').toBe(false)
    })

    await test.step('10. On device B, click [app-shell.nav.settings-link]', async () => {
      await deviceB.getByTestId('app-shell.nav.settings-link').click()
      // Expected: After step 10 [user.settings.two-factor.off-badge] shows on device B, no
      //   [user.settings.two-factor.on-badge] does, and [user.settings.passkeys.list] holds no
      //   [user.settings.passkeys.passkey-item], as for an account that never had them
      await expectTwoFactorRead(deviceB)
      await expect(deviceB.getByTestId('user.settings.two-factor.off-badge')).toBeVisible()
      await expect(deviceB.getByTestId('user.settings.two-factor.on-badge')).toHaveCount(0)
      await expect(deviceB.getByTestId('user.settings.passkeys.list')).toHaveAttribute(
        'data-state',
        'empty',
      )
      await expect(deviceB.getByTestId('user.settings.passkeys.passkey-item')).toHaveCount(0)
    })

    await test.step('11. On device A, click [app-shell.nav.settings-link], enter the password into [user.settings.two-factor.password-input], click [user.settings.two-factor.enable-button], enter the code an authenticator app shows now for the key in [user.settings.two-factor.key-cell] into [user.settings.two-factor.code-input], click [user.settings.two-factor.confirm-button] and click [user.settings.two-factor.hide-codes-button]', async () => {
      await page.getByTestId('app-shell.nav.settings-link').click()
      await turnSecondFactorOn(page, data.password)
      await page.getByTestId('user.settings.two-factor.hide-codes-button').click()
    })

    await test.step('12. On device A, open [screen:console.users], enter the operator email into [console.users.search-input], click [console.users.search-button], click [console.users.list.open-link] on its own [console.users.list.account-item], click [console.account.two-factor.remove-button] and confirm with [app-shell.confirmation.confirm-button]', async () => {
      await openUsers(page)
      await openAccount(page, data.operatorEmail)
      await resetButton.click()
      await page.getByTestId('app-shell.confirmation.confirm-button').click()
      // Expected: After step 12 [console.account.two-factor.error] carries [code:own-account] on
      //   device A, whose card still shows [console.account.two-factor-badge] and
      //   [console.account.operator-badge], and device A stays signed in
      await expect(page.getByTestId('console.account.two-factor.error')).toHaveAttribute(
        'data-code',
        'own-account',
      )
      await expect(badge).toBeVisible()
      await expect(page.getByTestId('console.account.operator-badge')).toBeVisible()
      await expectPathname(page, CONTRACT_ROUTES['console.account'])
      await expect(page.getByTestId('app-shell.nav')).toBeVisible()
    })
  })
})
