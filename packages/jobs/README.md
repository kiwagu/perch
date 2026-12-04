# Background jobs (`@workspace/jobs`)

## Role in the architecture

The background jobs' mechanism, shared by the processes that write and run them. A job is a row
of the `job` table in `directory`, written in the transaction of the change that calls for it and
run by the worker process, at least once and never twice at the same time. `domain/` holds the pure
rules: a job's draft and its id derived from a key, the retry schedule, the lost attempts' count,
a recurring kind's slots. `application/` holds the `JobStore` port, the `JobHandler` a kind runs
with and the `JobHandlers` registry a worker claims its kinds from.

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

## Commands

- `bun run test`, `bun run typecheck`, `bun run lint`.
