# Notifications (`@workspace/notifications`)

## Role in the architecture

The rules of the notifications both backend processes read. Today it holds the lower layer, a mail
sent to one address: the gateway queues such a mail as a job in the transaction of the change that
calls for it, and the worker sends it. That layer never reaches a feed, reads no preference and
cannot be turned off. `domain/` holds the job kind and its payload, the checks of the links those
mails carry, and the pure rule that tells a live link from a dead one; nothing here reads a database
or sends anything.

A queued mail is frozen when it is queued: the address it goes to, the language it is written in and
the names it shows (`@workspace/email`'s `AccountMail`), and the complete link the gateway built,
its token in it. When it runs, a link mail checks its link first, one check per link: a mail whose
link died meanwhile (spent, replaced, expired, its account gone or verified) is not sent. The link
and the check carry tokens, so the job clears them once it finished.

## Key exports

- `SEND_EMAIL`: the job kind `send.email`, its payload `sendEmailPayload` / `SendEmailPayload`
  (`{ mail, link?, check?, identity? }`: a link mail carries its link and its own link's check, a
  notice asking for a new password its link only, the other notices neither; `identity` is the
  account the mail is about, by which the account's teardown removes its jobs), and
  `SEND_EMAIL_TOKENS` (`link`, `check`), the fields cleared at the job's end.
- `linkCheck` / `LinkCheck`: a verification (`identity`, the token's `expiresAt` in ms), a reset
  (`identity`, `token`), a change of the email and a deletion (`identity`, the pending row's
  `jti`), an invitation (`invitation`, `token`). `LinkState`: what a check read, as it is when the
  mail runs.
- `linkLive(check, to, state, now)`: whether the link still works.

## Commands

- `bun run test`, `bun run typecheck`, `bun run lint`.
