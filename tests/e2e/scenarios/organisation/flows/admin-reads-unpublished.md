---
tags:
  - full
devices:
  A: admin
  B: member
data:
  Organisation key: generate
  Organisation name: generate
  Note by B: generate
---
# An admin reads a member's unpublished note and cannot change it

Where: [screen:organisation] on device A (user A, admin) and [screen:organisation] on device B (user B, member, another browser)

## Scenario: An admin sees another member's private note marked unpublished, with no control on it

### Steps
1. On device B, sign up as user B, open the link of its [mail:sign-up] and wait for [screen:user.profile]
2. On device A, sign up as user A, open the link of its [mail:sign-up], open [screen:organisation], enter the key and the name into [organisation.create.key-input] and [organisation.create.name-input] and click [organisation.create.submit-button]
3. On device A, enter the email of user B into [organisation.invite.email-input] and click [organisation.invite.submit-button]
4. On device B, open [screen:organisation] and click [organisation.received.accept-button] on the organisation's [organisation.received.item]
5. On device B, enter the note by B into [organisation.notes.new-textarea] and click [organisation.notes.add-button]

### Expected result
- Within 5 seconds of step 5 device A shows the note by B with [organisation.notes.unpublished-badge], without a reload
- Device A shows the note by B without [organisation.notes.edit-button], [organisation.notes.delete-button], [organisation.notes.publish-button] or [organisation.notes.unpublish-button]
