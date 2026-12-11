---
tags:
  - full
devices:
  A: guest
  B: admin
data:
  Organisation key: generate
  Organisation name: generate
  Note by A: generate
  Draft by A: generate
---
# Delete an account that is a member of another account's organisation

Where: [screen:user.settings] on device A (user A, member) and [screen:organisation] on device B (user B, admin, another browser)

## Scenario: The deleted account leaves the organisation; the note it published stays, read-only, and its draft goes

### Steps
1. On device A, sign up as user A, open the link of its [mail:sign-up] and wait for [screen:user.profile]
2. On device B, sign up as user B, open the link of its [mail:sign-up], open [screen:organisation], enter the key and the name into [organisation.create.key-input] and [organisation.create.name-input], click [organisation.create.submit-button], and invite user A with [organisation.invite.email-input] and [organisation.invite.submit-button]
3. On device A, open [screen:organisation], click [organisation.received.accept-button] on the organisation's [organisation.received.item], wait for [organisation.page.heading] to show the organisation name, enter the note by A into [organisation.notes.new-textarea], click [organisation.notes.add-button] and click [organisation.notes.publish-button] on the note by A, then add the draft by A with [organisation.notes.new-textarea] and [organisation.notes.add-button]
4. On device A, open [screen:user.settings], enter user A's password into [user.settings.deletion.password-input], click [user.settings.deletion.send-button], open the link of its [mail:request-account-deletion], click [user.delete-account.delete-button] and confirm with [app-shell.confirmation.confirm-button]
5. On device B, reload [screen:organisation] and wait for [organisation.notes.section] to reach [state:ready]

### Expected result
- Within 5 seconds of step 3 [organisation.notes.list] on device B holds the note by A and the draft by A, the draft with [organisation.notes.unpublished-badge]
- After step 4 [user.delete-account.message] carries [code:account-deleted] on device A
- Within 5 seconds of step 4 device B no longer shows the draft by A, and still shows the note by A without [organisation.notes.edit-button], [organisation.notes.delete-button] or [organisation.notes.unpublish-button], without a reload
- After step 5 [organisation.members.list] on device B holds only user B's [organisation.members.item], and [organisation.notes.list] still holds the note by A, without [organisation.notes.edit-button], [organisation.notes.delete-button] or [organisation.notes.unpublish-button], and no longer the draft by A
