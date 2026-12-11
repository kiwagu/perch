---
tags:
  - full
devices:
  A: admin
  B: admin
data:
  Organisation key: generate
  Organisation name: generate
  Note: generate
  Words added on device A: generate
  Words added on device B: generate
---
# Two devices of one author edit a note offline and keep both edits

Where: [screen:organisation] on device A (user A, admin) and [screen:organisation] on device B (user A again, another browser)

## Scenario: Text added to one note on two offline devices of its author survives on both

### Steps
1. On device A, sign up as user A, open the link of its [mail:sign-up], open [screen:organisation], enter the key and the name into [organisation.create.key-input] and [organisation.create.name-input] and click [organisation.create.submit-button]
2. On device A, enter the note into [organisation.notes.new-textarea] and click [organisation.notes.add-button]
3. On device B, sign in with the same account, wait for [screen:user.profile] and open [screen:organisation]
4. Take device A's browser and device B's browser offline
5. On device A, click [organisation.notes.edit-button] on the note, put the words added on device A before its text in [organisation.notes.edit-textarea] and click [organisation.notes.save-button]
6. On device B, click [organisation.notes.edit-button] on the note, put the words added on device B after its text in [organisation.notes.edit-textarea] and click [organisation.notes.save-button]
7. Bring device A's browser and device B's browser back online

### Expected result
- After step 3 device B shows the note in [organisation.notes.list]
- After step 6 each device shows only its own words with the note, and the [app-shell.sync-message] of each carries [code:offline]
- After step 7 the [app-shell.sync-message] of each device carries [code:synced], and both devices show one note holding the words added on device A, the note and the words added on device B, in that order, without a reload
