# Deliveries (module `deliveries`)

## Role in the architecture

What the worker delivers. Today it runs the lower layer's `send.email`: one mail to one address,
queued by the gateway in the transaction of the change that called for it. A link mail first
checks its link as the directory holds it now (`LinkStates`, the rule `linkLive` of
`@workspace/notifications`): a link that died meanwhile ends the job without sending, logged as
`link-dead` with its template, never its address or link; a link that could not be read is retried.
Then the mail is written as it was queued (`@workspace/email`'s `renderAccountMail`; one that cannot
be written gives up at once, by the render's code) and handed to the mail port, unless the attempt's
signal was aborted; a server that does not take it is retried on the jobs' schedule. The job clears
its link and its check when it finishes.

## Surface

- `sendEmail({ mail, links, clock, log })` (`application/send-email.handler.ts`): the handler.
- `LinkStates` (`application/link-states.port.ts`): `read(check)`, the link as it is now.
- `SurrealLinkStates({ db })` (`adapters/surreal-link-states.ts`): one read of the directory per
  link: a verification's account, the pending row of a reset, a change of the email or a deletion
  (read with its account in the same statement, so a row left behind by a teardown that ran
  meanwhile never makes the link of a removed account live), an invitation.

## Commands

- `bun run test` in `apps/worker`: the handler over a stand-in `LinkStates` and the mail outbox, the
  adapter over an embedded directory.
