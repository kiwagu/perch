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
# Hand an organisation over, then delete the account

Where: [screen:organisation] and [screen:user.settings] on device A (user A, admin) and [screen:organisation] on device B (user B, another browser)

## Scenario: The only admin makes a member an admin, makes itself a member, then deletes its account; the organisation stays with the new admin and keeps the note the deleted account published, read-only, but not its draft

### Steps
1. On device B, sign up as user B, open the link of its [mail:sign-up] and wait for [screen:user.profile]
2. On device A, sign up as user A, open the link of its [mail:sign-up], open [screen:organisation], create the organisation with [organisation.create.submit-button], enter the note by A into [organisation.notes.new-textarea], click [organisation.notes.add-button] and click [organisation.notes.publish-button] on the note by A, then add the draft by A with [organisation.notes.new-textarea] and [organisation.notes.add-button]
3. On device A, enter the email of user B into [organisation.invite.email-input] and click [organisation.invite.submit-button]
4. On device B, open [screen:organisation] and click [organisation.received.accept-button] on the organisation's [organisation.received.item]
5. On device A, reload [screen:organisation] and, on user B's [organisation.members.item], set [organisation.members.role-select] to [value:admin]
6. On device A, on its own [organisation.members.item], set [organisation.members.role-select] to [value:member]
7. On device A, open [screen:user.settings], enter user A's password into [user.settings.deletion.password-input], click [user.settings.deletion.send-button], open the link of its [mail:request-account-deletion], click [user.delete-account.delete-button] and confirm with [app-shell.confirmation.confirm-button]
8. On device B, reload [screen:organisation] and wait for [organisation.notes.section] to reach [state:ready]

### Expected result
- After step 4 device B shows the note by A in [organisation.notes.list] and not the draft by A
- Within 5 seconds of step 5 device B shows the draft by A with [organisation.notes.unpublished-badge], without a reload
- After step 6 [app-shell.toast] carries [code:role-changed] on device A, [organisation.page.role-badge] carries [value:member], and no [organisation.members.list] and no [organisation.invite.form] show
- After step 6 device B still shows the draft by A with [organisation.notes.unpublished-badge], without a reload
- After step 7 [user.delete-account.message] carries [code:account-deleted] on device A
- Within 5 seconds of step 7 device B no longer shows the draft by A, and still shows the note by A without [organisation.notes.edit-button], [organisation.notes.delete-button] or [organisation.notes.unpublish-button], without a reload
- After step 8 device B shows [organisation.page.role-badge] carrying [value:admin], [organisation.members.list] holding only user B's [organisation.members.item], and the note by A in [organisation.notes.list] without [organisation.notes.edit-button], [organisation.notes.delete-button] or [organisation.notes.unpublish-button], and not the draft by A
