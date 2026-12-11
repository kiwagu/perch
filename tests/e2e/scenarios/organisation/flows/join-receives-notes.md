---
tags:
  - full
devices:
  A: admin
  B: member
data:
  Organisation key: generate
  Organisation name: generate
  First note by A: generate
  Second note by A: generate
---
# A member who joins receives the notes written before

Where: [screen:organisation] on device A (user A, admin) and [screen:organisation] on device B (user B, another browser)

## Scenario: Device B receives every published note of the organisation once its account joins

### Steps
1. On device B, sign up as user B, open the link of its [mail:sign-up] and wait for [screen:user.profile]
2. On device A, sign up as user A, open the link of its [mail:sign-up], open [screen:organisation], enter the key and the name into [organisation.create.key-input] and [organisation.create.name-input] and click [organisation.create.submit-button]
3. On device A, add the first note by A and then the second note by A with [organisation.notes.new-textarea] and [organisation.notes.add-button], and click [organisation.notes.publish-button] on each
4. On device A, enter the email of user B into [organisation.invite.email-input] and click [organisation.invite.submit-button]
5. On device B, open [screen:organisation] and click [organisation.received.accept-button] on the organisation's [organisation.received.item]

### Expected result
- After step 5 device B shows the first note by A and the second note by A in [organisation.notes.list], oldest first, without a reload
- Device B shows neither note with [organisation.notes.edit-button] or [organisation.notes.delete-button]
