---
tags:
  - full
devices:
  A: admin
  B: member
data:
  Organisation key: generate
  Organisation name: generate
  Note by A: generate
---
# A note stays private until its author publishes it

Where: [screen:organisation] on device A (user A, admin) and [screen:organisation] on device B (user B, member, another browser)

## Scenario: Another member sees a note only while its author has it published

### Steps
1. On device B, sign up as user B, open the link of its [mail:sign-up] and wait for [screen:user.profile]
2. On device A, sign up as user A, open the link of its [mail:sign-up], open [screen:organisation], enter the key and the name into [organisation.create.key-input] and [organisation.create.name-input] and click [organisation.create.submit-button]
3. On device A, enter the email of user B into [organisation.invite.email-input] and click [organisation.invite.submit-button]
4. On device B, open [screen:organisation] and click [organisation.received.accept-button] on the organisation's [organisation.received.item]
5. On device A, enter the note by A into [organisation.notes.new-textarea] and click [organisation.notes.add-button]
6. On device A, click [organisation.notes.publish-button] on the note by A
7. On device A, click [organisation.notes.unpublish-button] on the note by A

### Expected result
- After step 5 device A shows the note by A with [organisation.notes.unpublished-badge] and [organisation.notes.publish-button], and device B shows [organisation.notes.empty-message]
- After step 6 [app-shell.toast] carries [code:set-note-visibility-done] on device A
- Within 5 seconds of step 6 device B shows the note by A in [organisation.notes.list] without [organisation.notes.edit-button], [organisation.notes.delete-button] or [organisation.notes.unpublish-button], without a reload, and device A shows it with [organisation.notes.unpublish-button] and without [organisation.notes.unpublished-badge]
- Within 5 seconds of step 7 device B shows [organisation.notes.empty-message] again, without a reload, and a reload of [screen:organisation] still shows no note
