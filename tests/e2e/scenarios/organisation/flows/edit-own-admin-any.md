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
  Note by B: generate
  Note by B, edited by B: generate
---
# Edit only your own notes; an admin reads every note

Where: [screen:organisation] on device A (user A, admin) and [screen:organisation] on device B (user B, member, another browser)

## Scenario: A member and an admin each change only their own notes, the admin reads the member's unpublished note, and both see every change

### Steps
1. On device B, sign up as user B, open the link of its [mail:sign-up] and wait for [screen:user.profile]
2. On device A, sign up as user A, open the link of its [mail:sign-up], open [screen:organisation], enter the key and the name into [organisation.create.key-input] and [organisation.create.name-input] and click [organisation.create.submit-button]
3. On device A, enter the email of user B into [organisation.invite.email-input] and click [organisation.invite.submit-button]
4. On device A, enter the note by A into [organisation.notes.new-textarea], click [organisation.notes.add-button] and click [organisation.notes.publish-button] on the note by A
5. On device B, open [screen:organisation] and click [organisation.received.accept-button] on the organisation's [organisation.received.item]
6. On device B, enter the note by B into [organisation.notes.new-textarea] and click [organisation.notes.add-button]
7. On device B, click [organisation.notes.edit-button] on the note by B, enter the note by B edited by B into [organisation.notes.edit-textarea] and click [organisation.notes.save-button]
8. On device B, click [organisation.notes.publish-button] on the note by B
9. On device B, click [organisation.notes.delete-button] on the note by B and confirm with [app-shell.confirmation.confirm-button]
10. On device A, click [organisation.notes.delete-button] on the note by A and confirm with [app-shell.confirmation.confirm-button]

### Expected result
- After step 5 device B shows the note by A without [organisation.notes.mine-badge], [organisation.notes.edit-button], [organisation.notes.delete-button], [organisation.notes.publish-button] or [organisation.notes.unpublish-button]
- After step 6 device B shows the note by B with [organisation.notes.mine-badge], [organisation.notes.edit-button], [organisation.notes.delete-button], [organisation.notes.publish-button] and [organisation.notes.unpublished-badge]
- Within 5 seconds of step 7 device A shows the note by B edited by B with [organisation.notes.unpublished-badge], without a reload; the delay is reported as "note-edit-sync-latency-ms"
- Device A shows [organisation.notes.edit-button] and [organisation.notes.delete-button] on the note by A, and the note by B without [organisation.notes.edit-button], [organisation.notes.delete-button], [organisation.notes.publish-button] or [organisation.notes.unpublish-button]
- Within 5 seconds of step 8 device A shows the note by B without [organisation.notes.unpublished-badge], without a reload
- Within 5 seconds of step 9 device A shows only the note by A
- After step 10 both devices show [organisation.notes.empty-message]
- Neither device loaded a page since it signed up
