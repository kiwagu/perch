# Worker (`@workspace/worker`)

## Role in the architecture

The second backend process beside the gateway: it runs the background jobs of the `job` table in
the `directory` database. It has no public interface and opens no region; it connects as its own
user of the `directory` database alone and never applies the schema, which the gateway owns.
Several workers may run at once: each claims only the kinds it has handlers for, and a job runs at
most once at a time.

## Key exports

- `src/index.ts`: the process's entry (`bun apps/worker/src/index.ts`). It reads `SURREAL_URL` (the
  database's `ws(s)://` endpoint), `WORKER_SURREAL_USER` and `WORKER_SURREAL_PASS` (its user of
  the `directory` database), `WORKER_SMTP_URL` (the `smtp://` or `smtps://` address of the mail
  server the account mails go out through, with no query string or fragment, naming its host by a
  domain name or an IP address) and `WORKER_MAIL_FROM` (the From of every mail, an address with or
  without a name), and `LOG_LEVEL`; an invalid variable ends it with exit code 1, naming the
  variable and never its value. It then checks that the mail server answers, and does not start
  without one (`mail:UNREACHABLE`, exit code 1) before it opens its database. SIGINT and SIGTERM
  stop it: the loop stops, then the database closes.
- `src/composition/root.ts`: `createWorkerRoot`, the only place that opens the database and builds
  the store, the executor, the handlers (`workerHandlers`: `jobs.purge` and `send.email`, over the
  mail port it is given) and the loop. Its connection keeps reconnecting after an
  outage of any length, at most ten seconds apart. `start()` waits until the database holds the
  job table, logging `jobs:SCHEMA_PENDING` every five seconds, seeds the recurring jobs, starts the
  loop and logs `worker ready`.
- `src/deliveries/` (module `deliveries`): `sendEmail`, the kind `send.email`: one mail to one
  address, queued by the gateway; a link mail checks its link first and is not sent once it died.
- `src/mail/` (module `mail`): `MailPort` and its SMTP adapter `SmtpMailer`, which the root hands
  the deliveries.
- `src/jobs-purge.ts`: `jobsPurge`, the recurring kind `jobs.purge`, daily at 03:00 UTC: it deletes
  done and given-up jobs finished more than fourteen days ago, a thousand at a time, at most twenty
  batches per status in one attempt, then runs again at once.
- `src/executor/` (module `executor`): `ExecutorLoop`, which drives the jobs package's
  `JobExecutor` on the worker's clock (the poll, the slots, the cut, the hung bound, the stop).

## Commands

- `bun run dev`: the worker under `bun --watch`, as root `bun run dev` runs it with this
  checkout's dev stand (its settings from `scripts/stand-gateway/`).
- `bun run test`, `bun run typecheck`, `bun run lint`: the specs on an embedded database and a
  manual clock, and the process's refusal of an invalid environment.
- `bun run test:db`: the worker on the stand's SurrealDB at `SURREAL_URL` (set by `bun run test:db`
  at the repository root), in a namespace of its own, as its own database user: the schema wait,
  a start with no gateway, two workers side by side, a job a stopped worker held, a database
  outage longer than the driver's own retries (through a TCP proxy, about two minutes).
