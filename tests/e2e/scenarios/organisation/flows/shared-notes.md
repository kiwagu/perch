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
  Bio of A: generate
---
# Share notes inside an organisation and keep private data private

Where: [screen:organisation] on device A (user A) and [screen:organisation] on device B (user B, another browser)

## Scenario: Two members of one organisation see each other's published notes and nothing private

### Steps
1. On device B, sign up as user B, open the link of its [mail:sign-up] and wait for [screen:user.profile]
2. On device A, sign up as user A, open the link of its [mail:sign-up], open [screen:organisation], enter the key and the name into [organisation.create.key-input] and [organisation.create.name-input] and click [organisation.create.submit-button]
3. On device A, enter the email of user B into [organisation.invite.email-input] and click [organisation.invite.submit-button]
4. On device A, enter the note by A into [organisation.notes.new-textarea], click [organisation.notes.add-button] and click [organisation.notes.publish-button] on the note by A
5. On device A, open [screen:user.profile], enter the bio of A into [user.profile.bio-textarea], click [user.profile.save-button] and open [screen:organisation] again
6. On device B, open [screen:organisation] and click [organisation.received.accept-button] on the organisation's [organisation.received.item]
7. On device B, enter the note by B into [organisation.notes.new-textarea] and click [organisation.notes.add-button]
8. On device B, click [organisation.notes.publish-button] on the note by B

### Expected result
- After step 2 device A shows the organisation name in [organisation.page.heading] and [organisation.page.role-badge] with [value:admin]
- After step 3 device A shows [app-shell.toast] carrying [code:invited] and user B's email in [organisation.sent.list]
- After step 6 device B shows the organisation name in [organisation.page.heading], [organisation.page.role-badge] with [value:member] and the note by A in [organisation.notes.list], without a reload
- Within 5 seconds of step 7 device A shows the note by B in [organisation.notes.list] with [organisation.notes.unpublished-badge], without a reload; the delay is reported as "note-sync-latency-ms"
- Within 5 seconds of step 8 device A shows the note by B without [organisation.notes.unpublished-badge], without a reload
- Device B shows no [organisation.members.list] and no [organisation.invite.form]
- Device B shows nothing of user A's profile: its [screen:user.profile] shows user B's own name in [user.profile.heading] and an empty [user.profile.bio-textarea]
