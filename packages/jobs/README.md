# Background jobs (`@workspace/jobs`)

## Role in the architecture

The background jobs' mechanism, shared by the processes that write and run them. A job is a row
of the `job` table in `directory`, written in the transaction of the change that calls for it and
run by the worker process, at least once and never twice at the same time. `domain/` holds the pure
rules: a job's draft and its id derived from a key, the retry schedule, the lost attempts' count,
a recurring kind's slots. `application/` holds the `JobStore` port, the `JobHandler` a kind runs
with, the `JobHandlers` registry a worker claims its kinds from, and the `JobExecutor` use case,
the worker's steps on the `Clock`. `adapters/` holds
`SurrealJobStore`, the store over a database connection, with its statements; a composition root
builds one over its own connection.

## Key exports

- Domain: `jobDraft(kind, payload, { runAt, key? })` (a checked `JobDraft`, or
  `jobs:PAYLOAD_INVALID`), `jobIdFromKey(key)`, `afterFailure`, `afterExpiry`, `nextSlot`,
  `rearmRecurring`; the types `JobKind`, `JobPayload`, `JobStatus`, `JobFailure`, `JobNext`,
  `RecurringSchedule`; `JOB_LIMITS` (the schedule's pauses, the counters' limits, the lease, the
  cut, the slots, the poll, the retention) and `JOB_CODES`.
- Application: the port `JobStore` (`claim`, `expired`, `end` under the attempt's generation with
  its children, `seed`, `purge`, `tablePresent`) with `ClaimedJob`, `ExpiredJob`, `JobEnding`;
  `JobHandler` (`kind`, `recurring?`, `tokens?`, `run(payload, { signal, job })`), `JobDone`,
  `AttemptContext`; `JobHandlers` (`add`, `kinds`, `get`, `recurring`; a payload its kind refuses
  ends as a terminal `jobs:PAYLOAD_INVALID`; a kind added twice throws `JobKindTakenException`).
- `JobExecutor({ store, handlers, clock, log })`: `seed()` (each recurring kind's one row at its
  next slot), `recover()` (lost attempts of its kinds: one expiry, a minute's pause, the tenth gives
  up with `jobs:LEASE_EXPIRED`), `claim(limit)` (lease 2 min; a claim that answers more than 30 s
  after it was sent hands out nothing, `jobs:CLAIM_LATE`, and leaves its jobs to their lease), `attempt(job, signal)` (never
  rejects; a throw is the failure `jobs:ATTEMPT_THREW`), `end(job, outcome)` (done, or the retry
  schedule; a recurring kind re-armed; a finished job's token fields cleared; children inserted
  with it; `again` from a kind that does not recur throws `JobAgainNotRecurringException`). Logs
  carry the kind, the job and the code, never the payload.

- `./adapters`: `SurrealJobStore({ db })`, the `JobStore` over the `job` table: the claim (one
  statement over `job_status_run_at`, a new random generation per job, retried on a write
  conflict), the ending (one transaction fenced by the generation, which throws `jobs:FENCED` and
  keeps nothing when the attempt no longer holds the job, and inserts the children unless their
  key's row exists), the lost jobs (`job_status_lease_until`), the seed, the purge
  (`job_status_finished_at`) and the check that the table holds every field it uses.
  `jobDraftRow(draft)` is a draft as a row of `job`, the one shape every insert of a draft takes.
  A source that writes a job passes it as `$job` to its own transaction's statement, which calls
  the schema's `fn::job_enqueue($job)` in the branch that makes its change, so the job commits
  with the change or not at all and a statement run again adds nothing; `NONE` inserts nothing. A
  job about an account names it as its payload's `identity`; the table keeps it beside the payload
  as the column `identity` (index `job_identity`), which the account's teardown deletes its jobs
  by.

- `./testing`: `insertJobs(db, rows)`, `readJob(db, id)` and `jobKeys(db, kind)`, the `job` rows
  specs of the jobs and of their workers write and read directly.

## Commands

- `bun run test`, `bun run typecheck`, `bun run lint`: the specs run the store on an embedded
  database.
- `bun run test:db` (one file at a time: the suites share one namespace of the stand): the store
  and a source's enqueue on the stand's SurrealDB at `SURREAL_URL` (set by `bun run test:db`
  at the repository root), as a user of one database with the worker's role: index use, two
  connections claiming and ending at once.
