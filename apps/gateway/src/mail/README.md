# Mail (module `mail`)

## Role in the architecture

How the gateway hands the account mails to the worker: it knows no mail server, and sends nothing
itself. Each mail is a `send.email` job of the directory (`@workspace/notifications`), which the
worker (`apps/worker`) checks, writes with `@workspace/email` and sends. `MailQueue` drafts those
jobs. A mail that follows a change of the gateway's own is a job row its change's transaction
inserts (`job(what, payload)`, inserted by the schema's `fn::job_enqueue`), so it commits with the
change or not at all. A mail whose change committed elsewhere (Better Auth's, or a write already
done) is queued on its own (`enqueue(what, read)`): it starts at once and returns, so the request
that asked for it never waits for it, and a mail about an account is queued only while that account
exists, so a teardown that ran between its read and its insert is not followed by a job about it; a mail that could not be read or queued is logged by its code
(`data:WRITE_FAILED` for a job the directory refused), never with its address, name or link.
`drained()` resolves once every mail started was queued or failed, for a gateway that closes its
directory.

## Surface

- `MailQueue({ directory, clock, log })` (`mail-queue.ts`): `job`, `enqueue`, `drained`;
  `MailJobRow`, `MailQueueLog`, `MailQueueOptions`. Its statement `surql/mail-enqueue.surql`.
- Fixtures: `Outbox` (`__fixtures__/outbox.ts`: every mail queued in a directory, each written as the
  worker writes it, `next(address, seen)` waiting for one, `queued()` the payloads) and `linkToken`;
  `isMailEnqueue` and `enqueued` (`__fixtures__/mail-enqueue.ts`: tell a queuing apart, to hold or
  fail it, and queue a drafted job as a transaction would).

## Commands

- `bun run test` in `apps/gateway` runs `mail-queue.spec.ts` and the fixtures' own
  `__fixtures__/outbox.spec.ts`.
