# Worker (`@workspace/worker`)

## Role in the architecture

The second backend process beside the gateway: it runs the background jobs of the `job` table in
the `directory` database. It has no public interface and opens no region; it connects as its own
user of the `directory` database alone and never applies the schema, which the gateway owns.
Several workers may run at once: each claims only the kinds it has handlers for, and a job runs at
most once at a time.

## Key exports

- `src/executor/` (module `executor`): `ExecutorLoop`, which drives the jobs package's
  `JobExecutor` on the worker's clock (the poll, the slots, the cut, the hung bound, the stop).

## Commands

- `bun run test`, `bun run typecheck`, `bun run lint`.
