# Data layer (`@workspace/data`)

## Role in the architecture

The only package that depends on the SurrealDB driver. It opens the local database
(applying the schema only when its text changed since the last opening), runs shapes and
commands compiled from `.surql` files, announces table changes so watched shapes rerun, and
gives the gateway's accounts their database through SurrealDB's Better Auth adapter. The
account types (`AuthUser`, `SignUpInput`, `SignInInput`, `CodeStep`) are shared by the gateway and
the web application. Above this package ids are entity id strings and times are `Date`s; driver record
ids and datetimes do not leave it.

## Key exports

- Ports with tokens: `ShapeRunnerPort` / `SHAPE_RUNNER`, `WritePathPort` / `WRITE_PATH`,
  `LocalDbPort` / `LOCAL_DB`.
- Account types: `AuthUser` (an identity's id and email), `SignUpInput` (email, password, the
  account's own name and its language), `SignInInput` (email, password, and `signOutOldest`, which
  confirms a sign-in past the account's limit of devices; unconfirmed, such a sign-in signs nothing
  in and answers the outcome `device-limit` at the gateway and session boundaries, which the seed
  client's facade keeps as the error `data:DEVICE_LIMIT`), `CodeStep` (the challenge a password step answered and the email typed
  there, which the code step of the sign-in carries). The second factor and the passkeys have
  their codes: `data:INVALID_CODE`, `data:CODE_EXPIRED`, `data:TWO_FACTOR_CHANGED`,
  `data:PASSKEY_UNKNOWN` and `data:PASSKEY_CANCELLED`.
- Adapters: `openLocalDb`, `connectLocalDb`, `applySchema`, `ShapeRunner`, `runCommand`,
  `SurrealWritePath`. `connectLocalDb` connects and selects the database without its schema step,
  for a process whose database another process brings up to date (the worker beside the
  gateway); with `keepReconnecting` a server connection that drops is tried again without end, at
  most ten seconds apart, instead of the driver's five attempts; `openLocalDb` is that connection
  followed by the schema step.
  `applySchema(local, schema)` applies a schema to an open database and remembers it, as
  `openLocalDb` does when the schema changed, failing with `data:QUERY_FAILED`. A
  `LocalDb` closes once however often `close()` is called; `destroy()` closes it and deletes
  what it stored (the browser's IndexedDB database of an `indxdb://` address; an in-memory
  database is gone once closed). `deleteLocalDb(url)` deletes what a database that is not open
  stored, the same way, without opening it.
- `runAsOperator`: runs one SurrealQL text as a system user without applying the schema
  (a stand's namespaces, databases and system users), failing at once when the server
  does not answer.
- `Shape`, `Command` (with an optional Standard Schema `schema` for its params),
  `TableChange`, `publishChange`, `onChange`, `DataError`.
- `./engines/node`: `nodeEngines()`, embedded engines for Bun and Node; `./engines/remote`:
  `remoteEngines()` for a SurrealDB server, opened as a system user through
  `openLocalDb({ credentials })` or `connectLocalDb({ credentials })` (a root user, a namespace
  user when the credentials name the namespace, or a user of one database alone when they name
  the namespace and the database), and `wsRpcUrl`, the server's WebSocket RPC endpoint for any of its
  `http(s)://` or `ws(s)://` addresses; `./engines/wasm`: `wasmEngines()`, browser engines in a
  Web Worker (Vite builds only); `./engines/wasm-module`: `wasmEngineModule`, the address of
  the WASM module that worker loads, for a page that fetches it ahead of the engine.
- `./schema-files`: `readSchema(database)`, the schema of the `directory` or the `tenant`
  database as one text: the common files, then the database's own (Bun and Node).
- Database names: `NAMESPACE` (`app`) and `DIRECTORY` (`directory`), the namespace of the
  platform's databases and its central database, as the gateway and the worker open them.
- Organisation names: `tenantDatabase(key)` (`t_<key>`) and `tenantRegionId(key)`
  (`tenant:<key>`), for a key the kernel's `isTenantKey` accepts.
- `./surql-names` (also from the root): `surqlComponentFile`, `surqlExportName`, `camelCase`,
  `pascalCase`, the names that bind a `.surql` file to its generated module, shared by the
  modeling stage and the bundler plugins.
- `./bun-plugin-surql`: the `.surql` loader for Bun, imported first by CLIs.
- `./better-auth-adapter`: `surrealAuthAdapter(local)`, Better Auth's database on an open
  connection through SurrealDB's adapter (Bun and Node; the adapter is patched under `patches/`
  to use the connection's driver classes, to give each transaction a handle of its own, so
  concurrent requests never run inside each other's transactions, to leave a failed join's
  error to its caller instead of printing it whole, the query's bindings with it, to stderr, and
  to add the single-row `consumeOne` and `incrementOne` Better Auth calls, each one statement, so
  of two callers racing for a row exactly one finds it as it was; a statement the database refuses
  for a conflict runs again, a transaction it refuses fails with the conflict and is not run again).
- Value helpers: `recordId`, `recordRef`, `recordTableOf`, `toDriverParams`, `fromDriverValue`.
- `./testing`: `openTestDb({ schema?, namespace?, database? })` (in-memory database with the
  directory schema by default), `readSchema(database)`,
  `FakeShapeRunner` (a runner without a database for component tests),
  `interceptQueries()` (holds or fails queries, as a slow or broken database would; its
  queries keep `retry()`).
- `./vite-plugin-surql`: `surqlPlugin()` loads plain `.surql` files as text; `./surql` types such imports.

## Commands

- `bun run test`: unit tests and functional tests on an embedded in-memory database.
- `bun run typecheck`, `bun run lint`.
