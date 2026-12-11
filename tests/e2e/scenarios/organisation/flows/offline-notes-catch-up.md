---
tags:
  - full
devices:
  A: admin
  B: member
data:
  Organisation key: generate
  Organisation name: generate
  Kept note by A: generate
  Deleted note by A: generate
  New note by A: generate
---
# A member back online holds exactly the current notes

Where: [screen:organisation] on device A (user A, admin) and [screen:organisation] on device B (user B, member, another browser)

## Scenario: A note deleted and a note added while device B was offline reach it when it comes back

### Steps
1. On device B, sign up as user B, open the link of its [mail:sign-up] and wait for [screen:user.profile]
2. On device A, sign up as user A, open the link of its [mail:sign-up], open [screen:organisation], enter the key and the name into [organisation.create.key-input] and [organisation.create.name-input] and click [organisation.create.submit-button]
3. On device A, add the kept note by A and the deleted note by A with [organisation.notes.new-textarea] and [organisation.notes.add-button] and click [organisation.notes.publish-button] on each, then invite user B with [organisation.invite.email-input] and [organisation.invite.submit-button]
4. On device B, open [screen:organisation] and click [organisation.received.accept-button] on the organisation's [organisation.received.item]
5. Take device B's browser offline
6. On device A, click [organisation.notes.delete-button] on the deleted note by A and confirm with [app-shell.confirmation.confirm-button], then add the new note by A with [organisation.notes.new-textarea] and [organisation.notes.add-button] and click [organisation.notes.publish-button] on it
7. Bring device B's browser back online
8. On device B, reload [screen:organisation]

### Expected result
- After step 4 device B shows the kept note by A and the deleted note by A in [organisation.notes.list]
- After step 6 device B still shows both, and its [app-shell.sync-message] carries [code:offline]
- After step 7 device B's [app-shell.sync-message] carries [code:synced], and device B shows the kept note by A and the new note by A in [organisation.notes.list] and not the deleted note by A, without a reload
- After step 8 device B shows the same two notes
