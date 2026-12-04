---
tags:
  - full
devices:
  A: identity
  B: identity
  C: guest
  D+: identity
data:
  Email: generate
  Password: generate
  Name: generate
---
# Confirm a sign-in past the device limit once a place freed

Where: [screen:user.sign-in] on device B, and [screen:device] on device A, with devices C onward, each another browser, while [invariant:device-limit.limit] is three or more

## Scenario: A sign-in confirmed after one of the account's devices was signed out meanwhile signs no other device out

### Steps
1. On device A, sign up with the email, the password and the name, open the link of [mail:sign-up] and wait for [app-shell.sync-message] to carry [code:synced] on [screen:user.profile]
2. On devices C onward in turn, sign in with the same account and wait for [app-shell.sync-message] to carry [code:synced] on [screen:user.profile], until the account is signed in on [invariant:device-limit.limit] devices: A and C onward
3. On device B, open [screen:user.sign-in], enter the email and the password into [user.sign-in.email-input] and [user.sign-in.password-input] and click [user.sign-in.submit-button]
4. On device A, which stays the device seen least recently, follow [app-shell.nav.devices-link] to [screen:device], click [device.list.revoke-button] on device C's [device.list.session-item], the second in sign-in order, confirm with [app-shell.confirmation.confirm-button] and wait for device C's [device.list.session-item] to carry [state:revoked]
5. On device B, click [user.sign-in.device-limit-dialog.confirm-button]
6. On device B, open [screen:device]

### Expected result
- After step 3 [user.sign-in.device-limit-dialog] carries [code:device-limit]
- After step 5 device B is on [screen:user.profile]
- After step 6 [device.list] holds one [device.list.session-item] more than [invariant:device-limit.limit]: device B's in [state:current], device C's, the second in sign-in order, in [state:revoked], and device A's and every other device's in neither, and device A still shows [app-shell.nav]
