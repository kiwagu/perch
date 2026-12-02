---
tags:
  - full
devices:
  A: operator
  B: identity
  C: guest
data:
  Operator email: generate
  Operator name: generate
  Email: generate
  Password: generate
  Name: generate
---
# Reset an account's second factor

Where: [screen:console.account] on device A, an operator; [screen:user.settings] on devices B and C, two browsers of the account, each with an authenticator that makes passkeys, unlocks them at once and keeps them until the browser closes, whatever the account does with them

## Scenario: The operator resets the second factor of an account that lost it: all its devices are signed out and its email told, none of its passkeys signs in, its password alone signs it in, its settings show no second factor, and the operator's own is refused

### Steps
1. On device A, sign up with the operator email, the password and the operator name, open the link of [mail:sign-up] and wait for [screen:user.profile]; then the host's command grants device A's account the operator role, as an operator is appointed, and device A reloads the page
2. On device B, sign up with the email, the password and the name, open the link of [mail:sign-up], click [app-shell.nav.settings-link] and click [user.settings.passkeys.add-button]
3. On device B, enter the password into [user.settings.two-factor.password-input], click [user.settings.two-factor.enable-button], enter the code an authenticator app shows now for the key in [user.settings.two-factor.key-cell] into [user.settings.two-factor.code-input], click [user.settings.two-factor.confirm-button] and click [user.settings.two-factor.hide-codes-button]
4. On device C, open [screen:user.sign-in], enter the email and the password into [user.sign-in.email-input] and [user.sign-in.password-input], click [user.sign-in.submit-button], enter the code the authenticator app shows now for the key of step 3 into [user.sign-in.code.code-input], click [user.sign-in.code.dialog.confirm-button], click [app-shell.nav.settings-link] and click [user.settings.passkeys.add-button]
5. On device A, open [screen:console.users], enter the email into [console.users.search-input], click [console.users.search-button] and click [console.users.list.open-link] on the account's [console.users.list.account-item]
6. On device A, click [console.account.two-factor.remove-button] and confirm with [app-shell.confirmation.confirm-button]
7. On device B, wait for [screen:user.sign-in] and click [user.sign-in.passkey-button]
8. On device C, wait for [screen:user.sign-in] and click [user.sign-in.passkey-button]
9. On device B, enter the email and the password into [user.sign-in.email-input] and [user.sign-in.password-input] and click [user.sign-in.submit-button]
10. On device B, click [app-shell.nav.settings-link]
11. On device A, click [app-shell.nav.settings-link], enter the password into [user.settings.two-factor.password-input], click [user.settings.two-factor.enable-button], enter the code an authenticator app shows now for the key in [user.settings.two-factor.key-cell] into [user.settings.two-factor.code-input], click [user.settings.two-factor.confirm-button] and click [user.settings.two-factor.hide-codes-button]
12. On device A, open [screen:console.users], enter the operator email into [console.users.search-input], click [console.users.search-button], click [console.users.list.open-link] on its own [console.users.list.account-item], click [console.account.two-factor.remove-button] and confirm with [app-shell.confirmation.confirm-button]

### Expected result
- After step 4 [user.settings.passkeys.list] on device C holds two [user.settings.passkeys.passkey-item], one made on each browser
- After step 5 [console.account.two-factor-badge] shows on device A, and so does [console.account.two-factor.remove-button]
- After step 6 [app-shell.toast] carries [code:two-factor-removed] on device A, the card stays, and neither [console.account.two-factor-badge] nor [console.account.two-factor.remove-button] shows; within 5 seconds devices B and C are both on [screen:user.sign-in], where [user.sign-in.notice-message] carries [code:signed-out-elsewhere]; [notice:accounts.remove-two-factor.two-factor-removed] reaches the email, its link leading to [screen:user.forgot-password]
- After step 7 the authenticator offers the passkey it still keeps, [user.sign-in.error] carries [code:passkey-unknown] on device B, and the URL is still [screen:user.sign-in]
- After step 8 the same holds on device C: the reset removed both passkeys
- After step 9 device B is on [screen:user.profile], [app-shell.notice-message] carries [code:welcome], and [user.sign-in.code.dialog] never showed: the password alone signs the account in
- After step 10 [user.settings.two-factor.off-badge] shows on device B, no [user.settings.two-factor.on-badge] does, and [user.settings.passkeys.list] holds no [user.settings.passkeys.passkey-item], as for an account that never had them
- After step 12 [console.account.two-factor.error] carries [code:own-account] on device A, whose card still shows [console.account.two-factor-badge] and [console.account.operator-badge], and device A stays signed in
