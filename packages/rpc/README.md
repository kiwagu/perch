# Procedure contract (`@workspace/rpc`)

## Role in the architecture

The contract of the gateway's request-reply entry, written by hand with oRPC's contract builder:
each platform action the entry serves is a procedure of the same name (`accounts.change-email`
is `contract.accounts['change-email']`, served at `/rpc/accounts/change-email`), with its input,
its output, the codes it refuses with and their statuses, and the platform roles it serves in
its `meta`. The gateway implements it and the web calls it with a typed client; it holds no
server code. The gateway's contract checks (`apps/gateway/src/platform-routes.spec.ts` and
`apps/gateway/src/platform-procedures.spec.ts`) hold it equal to `contract/domain/platform.yaml`:
its actions, parameters and their bounds, codes and roles. An input takes the action's
parameters and no other key; a bound whose refusal is `bad-request` is the input's (from the
kernel's `CONTRACT_VALUES`), one with a code of its own (a name's, an email's) is the use case's.
Inputs use only forms whose bounds JSON Schema shows (no pipe, transform or refinement; the one
overwrite is zod's own trim, before any length check), which the package's spec enforces.

## Key exports

- `.`: `contract` (`{ accounts: { list, read, rename, 'change-email', ban, unban,
  'revoke-sessions', 'remove-two-factor', 'send-reset', 'resend-verification', remove } }`) and
  `RpcContract`; the output schemas `listedAccountSchema` and `accountCardSchema` (dates as
  `Date`, what an account lacks as `null`); `PlatformRoleMeta`; the codes below.
- `./codes`: plain data with no import, safe for a page's first script: `ENTRY_CODES` (the codes
  any call may answer: `bad-request`, `unauthorized`, `internal`), `PROCEDURE_CODES` (each
  procedure's own codes by its action), `REFUSAL_STATUS` (each code's HTTP status; `rate-limited`
  carries `data.retryAfter`, whole seconds from 1), `ProcedureName`, `ProcedureCode`,
  `RefusalCode`.

## Commands

- `bun run test`: the contract's codes and statuses, roles, strict inputs and the input forms.
- `bun run typecheck`, `bun run lint`.
