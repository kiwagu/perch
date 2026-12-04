# Executor loop (module `executor`)

## Role in the architecture

The worker's driving adapter for the jobs package's `JobExecutor`: the runtime state the use case
does not keep. A poll every five seconds, and at once when a slot frees, takes back lost attempts
and claims due jobs for the free slots, four at most. Each attempt runs under its own signal, is
cut at a minute (written as the failure `jobs:ATTEMPT_TIMEOUT` while its slot stays held until its
promise settles) and is abandoned two minutes later (`jobs:ATTEMPT_HUNG`, its slot freed); with
four abandoned attempts outstanding nothing is claimed (`jobs:STALLED`). A stop claims nothing
more, aborts every running attempt, waits ten seconds at most for them and their endings, then
writes nothing: what it left running comes back through its lease, as one expiry.

## Surface

- `ExecutorLoop({ executor, clock, log })`: `start()`, `stop()`, `running()`, `abandoned()`.

## Commands

- `bun run test` in `apps/worker`: `loop.spec.ts`, on an embedded database and a manual clock.
