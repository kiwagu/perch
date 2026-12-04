# Executor loop (module `executor`)

## Role in the architecture

The worker's driving adapter for the jobs package's `JobExecutor`: the runtime state the use case
does not keep. A poll every five seconds, and at once when a slot frees, takes back lost attempts
and claims due jobs for the free slots, four at most. Each attempt runs under its own signal, is
cut at a minute (written as the failure `jobs:ATTEMPT_TIMEOUT` while its slot stays held until its
promise settles) and is abandoned two minutes later (`jobs:ATTEMPT_HUNG`, its slot freed). At
most four abandoned attempts are outstanding: past them an overdue attempt keeps its slot until one
of them settles and it takes that place; with four outstanding nothing is claimed
(`jobs:STALLED`). A stop disarms every cut and aborts every running attempt at once, launches
nothing a poll under way still claims (those jobs keep their lease), waits ten seconds at most for
the attempts and their endings, then writes nothing: what it left running comes back through its
lease, as one expiry, and a failure the stop's own abort caused is never written.

## Surface

- `ExecutorLoop({ executor, clock, log })`: `start()`, `stop()`, `running()`, `abandoned()`.

## Commands

- `bun run test` in `apps/worker`: `loop.spec.ts`, on an embedded database and a manual clock.
