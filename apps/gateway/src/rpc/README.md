# Request-reply entry (module `rpc`)

## Role in the architecture

The gateway's request-reply entry: the platform's actions served as procedures over oRPC's RPC
protocol, one POST per call, against the procedure contract of `@workspace/rpc`. It is a driving
adapter: it decodes a call, admits its caller, judges the roles the procedure's meta names, checks
the input against the contract, and hands the call to the procedure a feature module built over
its own use cases (`console/` builds the operator console's). It owns no rule of its own beyond
who may call and how a failure is answered. The server mounts it first among its routes; it
answers only under `/rpc/`, so every other path goes on to the routes after it.

A call is judged in this order, and nothing a refused call names is read before the gate: the
body is decoded, then the session middleware (`session.ts`) admits the caller with one session
read (its device header first, then its token; the platform roles are read with that session,
never kept from an earlier call), then the role gate (`role-gate.ts`) refuses a caller without a
role the procedure's meta names, then the input is checked against its schema, then the
procedure runs, and its output is checked against its schema.

## Surface

- `rpcEntry({ sessions, onFailure, procedures, log? })` (`entry.ts`), exported with `RPC_PREFIX`
  (`/rpc`), `RpcEntry` (the route, carrying the `router` it serves), `RpcImplementer` and
  `RpcProcedures` (what a feature module builds its procedures over) and `RpcContext` (what a
  procedure gets: the request, the client address `from`, the admitted `caller`). The module is
  entered through `index.ts` only.
- The wire: `POST /rpc/<procedure path>` (`accounts.change-email` at
  `/rpc/accounts/change-email`), `Authorization: Bearer <token>`, `X-Perch-Device: <device>`, the
  body `{ "json": <input> }`. A success answers 200 `{ "json": <output>, "meta": [...] }`, or `{}`
  for a procedure with no output; a refusal answers its status with
  `{ "json": { "defined": true, "code", "status", "message": <code>, "data"? } }`.
- A method other than POST under `/rpc/` answers 405 `{ "code": "method-not-allowed" }` with
  `Allow: POST`, before anything is read. A path under `/rpc/` that names no procedure answers
  nothing, so the server's plain 404 ends it. A 401 carries `WWW-Authenticate: Bearer`. A body past
  the server's 16 KiB cap gets the server's own 413, empty, before the entry sees it.
- The error boundary (`boundary.ts`, the handler's one interceptor), one place for each kind:

| What goes wrong | Answer | Logged |
|---|---|---|
| a method other than POST | 405 `method-not-allowed`, `Allow: POST` | no |
| a body that does not decode, an input its schema refuses | 400 `bad-request`, no issue list | no |
| no valid `X-Perch-Device` | 400 `bad-request` | no |
| no live session of that device | 401 `unauthorized` | no |
| a role the caller lacks | 403 `not-operator` | no |
| a refusal a procedure declares | its code and status, untouched | no |
| a session read or a use case that failed | 500 `internal` | once, by `onFailure`: code and message |
| an output its schema refuses, any other throw | 500 `internal` | once, `{ path }` and a fixed message |

  No answer carries a cause, a stack or an issue list, and no log line a thrown value's text.

## Commands

- `bun run --cwd apps/gateway test -- src/rpc`: the entry's specs (`entry.spec.ts`,
  `session.spec.ts`, `boundary.spec.ts`), over real gateway sessions and stub procedures.
- `bun run --cwd apps/gateway typecheck` and `bun run --cwd apps/gateway lint`.
