---
tags:
  - full
devices:
  A: admin
  B: identity
data:
  Organisation key: generate
  Organisation name: generate
  Published note by B: generate
  Private note by B: generate
---
# A removed member's private notes leave the admin's device

Where: [screen:organisation] on device A (user A, admin) and [screen:organisation] on device B (user B, member, another browser)

## Scenario: When user B is removed, its unpublished notes leave device A and its published ones stay read-only

### Steps
1. On device B, sign up as user B, open the link of its [mail:sign-up] and wait for [screen:user.profile]
2. On device A, sign up as user A, open the link of its [mail:sign-up], open [screen:organisation], enter the key and the name into [organisation.create.key-input] and [organisation.create.name-input] and click [organisation.create.submit-button]
3. On device A, enter the email of user B into [organisation.invite.email-input] and click [organisation.invite.submit-button]
4. On device B, open [screen:organisation] and click [organisation.received.accept-button] on the organisation's [organisation.received.item]
5. On device A, reload [screen:organisation]
6. On device B, add the published note by B and the private note by B with [organisation.notes.new-textarea] and [organisation.notes.add-button], and click [organisation.notes.publish-button] on the published note by B
7. On device A, click [organisation.members.remove-button] on user B's [organisation.members.item] and confirm with [app-shell.confirmation.confirm-button]

### Expected result
- Within 5 seconds of step 6 device A shows the private note by B with [organisation.notes.unpublished-badge] and the published note by B without it, without a reload
- After step 7 device A shows the published note by B in [organisation.notes.list], without [organisation.notes.edit-button], [organisation.notes.delete-button] or [organisation.notes.unpublish-button]
- Within 5 seconds of step 7 device A no longer shows the private note by B, without a reload
