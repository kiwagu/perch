---
tags:
  - full
devices:
  A: admin
  B: member
  C: member
data:
  Organisation key: generate
  Organisation name: generate
  Note by C: generate
---
# A demoted admin loses others' unpublished notes

Where: [screen:organisation] on device A (user A, admin), on device B (user B, another browser) and on device C (user C, a third browser)

## Scenario: Device B stops holding user C's private note once user B is no longer an admin

### Steps
1. On device B, sign up as user B, open the link of its [mail:sign-up] and wait for [screen:user.profile]
2. On device A, sign up as user A, open the link of its [mail:sign-up], open [screen:organisation], enter the key and the name into [organisation.create.key-input] and [organisation.create.name-input] and click [organisation.create.submit-button]
3. On device A, enter the email of user B into [organisation.invite.email-input] and click [organisation.invite.submit-button]
4. On device B, open [screen:organisation] and click [organisation.received.accept-button] on the organisation's [organisation.received.item]
5. On device A, reload [screen:organisation] and, on user B's [organisation.members.item], set [organisation.members.role-select] to [value:admin]
6. On device C, sign up as user C and open the link of its [mail:sign-up]; on device A, invite user C with [organisation.invite.email-input] and [organisation.invite.submit-button]; on device C, open [screen:organisation] and click [organisation.received.accept-button] on the organisation's [organisation.received.item]
7. On device C, enter the note by C into [organisation.notes.new-textarea] and click [organisation.notes.add-button]
8. On device A, on user B's [organisation.members.item], set [organisation.members.role-select] to [value:member]

### Expected result
- Within 5 seconds of step 7 device B shows the note by C with [organisation.notes.unpublished-badge], without a reload
- Within 5 seconds of step 8 device B shows [organisation.page.role-badge] carrying [value:member] and no longer shows the note by C, without a reload
