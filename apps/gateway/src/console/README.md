# Operators' console (module `console`)

## Role in the architecture

The gateway's console for the platform's operators: the accounts of the platform, found by a part
of their email or name a page at a time, one account's card, and what an operator does to an
account: its name, its email, a ban, the lift of a ban, a sign-out everywhere, the reset of its
second factor, its reset and verification mails, its removal. Each is a procedure of the gateway's
request-reply entry (`src/rpc/`), which admits only an operator: a valid device header, a live
session of that device that is no sign-in still waiting for its admission, and `operator` among
the account's platform roles, read with that session at every call, so a role the host's command
takes back refuses the next call with 403 `not-operator`. Nothing is read for a call the entry
refuses. The rest of the server enters the module through `index.ts`.

Its layers:

- `domain/`: its pure rules, with no IO: the form of an account's id (`account-id.rule.ts`) and the
  operator's own account (`own-account.rule.ts`).
- `application/`: one use case per action (`<action>.policy.ts`, one exported function each, over
  its ports), the turn of an account they share (`account-turn.policy.ts`) and the ports they take
  (`console.port.ts`: `ConsolePorts`, `ConsoleAsker`, `AccountSockets`, `ResendVerification`). A use
  case answers a value, a refusal (`Refused`), a mail past its allowance (`RateLimited`) or a
  failure of the gateway (`DataError`); it never sees the request.
- `console-procedures/`: the driving adapter, the eleven procedures of the `accounts` contract
  (`@workspace/rpc`) each over its use case (`procedures.ts`), and how a use case's answer becomes
  the procedure's (`answers.ts`).
- The driven adapters: the directory's services below, the sockets of accounts as the actions close
  them over the gateway's registry of connections (`account-sockets.ts`: 4004 after a ban, 4001
  otherwise), and the resend of a verification mail asked of Better Auth
  (`verification-resend.ts`). Only the server builds them, from the composition root's services.

`AccountDirectory` (`account-directory.ts`) reads the directory as the namespace user and writes
nothing. Its list (`surql/accounts-list.surql`) keeps the accounts whose email or shown name holds
the search in any case, the shown name being the profile's name or, for an account that has no
profile yet (it never signed in), the name it signed up with; it orders them newest first, two
made at the same instant by their id, so a page holds the same accounts every time it is read, and
answers one page with the number of them all from one transaction, so the two always agree. Each
identity meets its profile by one grouping of the rows of both tables: a subquery per identity
would scan every profile for each identity, the planner taking no index for a value of the outer
row. The list is a scan of both tables: no index serves a search for a part of a text. A list
answers no ban's reason, no password and no token. The card (`surql/account-read.surql`) is the
account by its identity: its email, whether it is verified, when it was made, whether it has a
profile, its shown name, when one of its devices was last seen among its session rows still kept
(ended ones included, a sign-in still waiting for its admission not; none for an account never
signed in), its operator mark, whether it is banned and the reason given, the key of its second
factor's row while the factor is on (its flag on and the row confirmed: a key still waiting for its
code is no factor), and its organisations (ready ones, by key) with its role in each; each of its
reads takes an index.

`AccountBans` (`account-bans.ts`) writes the ban, each in one transaction of the directory. A ban
(`surql/account-ban.surql`) marks the account banned with the reason given, trimmed (none when
nothing is left), with no lapse, and ends every session of it not ended already in the same
transaction: live ones, a sign-in or a verification still waiting for its admission, an expired one
(at its expiry), each with `banned` as its reason. So no session of a banned account stays usable
once the ban committed: an admission reads the ban in its own transaction, whichever commits
second sees the other, and refuses the account (`auth/README.md`); a failure of any write leaves
none of them done. An account banned already keeps its ban with the reason given now. A lift
(`surql/account-unban.surql`) clears the mark, the reason and the lapse, and ends nothing: the
devices the ban signed out stay signed out. Both answer `gone`, changing nothing, for an identity
no account has.

`AccountTwoFactors` (`account-two-factors.ts`) writes the reset of an account's second factor
(`surql/account-two-factor-reset.surql`) in one transaction of the directory: only while the
account's flag is on and its confirmed two-factor row is the one the operator's card showed, it
turns the flag off, deletes the account's two-factor rows (its key and its backup codes), its
passkeys and the pending registrations of one, ends its pending two-factor challenges with the rows
counting their codes (`fn::two_factor_challenges_end`), and ends every session of it not ended
already, a live one `revoked`. So the check and every removal are one step: a factor turned off, or
off and on anew, before it commits answers `changed` with nothing done, and one after it is a new
factor the reset never touched. An identity no account has answers `gone`.

`ProfileNames` (`profile-names.ts`) writes the name an operator gives an account into its profile,
the name people see, as a change of the server's own in the identity's private region through the
region hub (`writeRecord`): logged, projected into the directory and sent to every subscribed
device of the account like a batch of its own, so its devices show it as any change of the
profile, and one that was offline gets it at its next pull. The profile is found by its identity
(`surql/profile-of.surql`, by the profile's index on its identity), under any id; an account that
has no profile yet (it never signed in) gets nothing written (`no-profile`).

Every action on an account (`application/`) runs in the account's turn
(`GatewayRoot.accountTurns`, by its identity's key, `inAccountTurn`), the turn the auth mount's
changes of an account take, so two operators' actions on one account run one after the other and
never beside the account's own change of its password or email or its deletion; the account is
read again in its turn, and one removed meanwhile answers `account-gone`. Only the reset mail takes
the email's turn as well, inside the identity's, for its call to Better Auth. A verification mail
and the request of a change of the email take the identity's turn alone; the confirmation of that
change, in the auth mount, takes the identity's turn and then the new email's. Wherever both are
taken the identity's comes first and the email's inside it, never the other way round, so the two
never wait on each other in a circle.

A call is admitted by its session read at its start. A role taken away, or a session ended, while
the call waits for the account's turn does not stop it; the next call is refused. A turn cannot be
cancelled: a caller that goes away while its call waits or after its action began does not stop
the action, which runs to its end, and no action is asked again by itself after a failure whose
outcome is unknown.

- A rename (`application/rename.policy.ts`) holds the name to the profile page's rule (trimmed, 1 to the
  `profile.name` field's length) and writes it through `ProfileNames`; an account without a profile
  answers 409 `failed` (the card offers no rename then, so only a race meets it).
- A change of the email (`application/change-email.policy.ts`) is the account's own change of its email without its
  password (`auth/README.md`): one of the operator's address's mails and one of the account's
  changes within their window (`IDENTITY_EMAIL_CHANGES`); in the account's turn, an email another account holds,
  or the account's own, answers 409 `email-taken`, nothing changed and nothing sent; any other
  ends the account's pending change, its own or an operator's, keeps the new one and mails its
  link to the new email. The link's confirmation, in the auth mount, moves the email, marks it
  verified (so an account that never verified its own signs in with the new one, and its first
  sign-in starts it) and tells the old email.
- A reset mail and a verification mail (`application/send-reset.policy.ts`,
  `application/resend-verification.policy.ts`) are the mails the account could ask
  for itself, under its own allowances and one of the operator's address's mails. The reset mail's
  allowance is taken in the account's turn for the email the account has there, the email the
  mail goes to: a change of the email confirmed meanwhile takes the same turn, so it lands wholly
  before that read or after the mail, and the old email never pays for a mail to the new one. The
  mail is then asked of Better Auth in the email's turn, as the account's own request asks it
  (`AccountPasswords.requestReset`). An account whose email is verified gets no verification
  mail (409 `verified-before`); otherwise Better Auth is asked to send it again with the email
  alone and no header of the operator's request, so it sees no session and runs its path for a
  visitor, as the auth mount's resend asks it, and with no turn of the email: a verification of
  the email, which takes that turn alone, can verify the account after the console read it
  unverified and before Better Auth's resend, which then mails nothing while the console still
  answers done, a residue accepted.
- A removal (`application/remove.policy.ts`) is the account's own deletion without the mailed link: it
  leaves its organisations in their turns (`Organisations.leaveAll`, through the departure),
  whose check refuses the only admin of an organisation with other members (409 `last-admin`,
  nothing changed); once the departure is allowed, and before it writes anything, whom the notice
  goes to is read, every session of the account ends and its sockets close with 4001; then it
  leaves its organisations (one it alone belongs to goes with it), its own rows are removed
  (`AccountTeardown.remove`, which removes every job about the account and queues the notice to
  the email it had in the same step) and its sockets close with 4001 once more. One that failed part way is completed by asking for it again.
- A ban and a sign-out everywhere (`application/ban.policy.ts`,
  `application/revoke-sessions.policy.ts`) close the account's sockets only once what
  ended its sessions committed, still in its turn: 4004 (`CLOSE.banned`) after a ban, 4001
  (`CLOSE.revoked`) after a sign-out everywhere, which ends the sessions as the account's own
  sign-out everywhere does (`AuthSessions.revokeAll`: a live one `revoked`, an expired one at its
  expiry).
- The console's sign-out everywhere and its reset of the second factor, like the account's own
  sign-out everywhere, are actions that end an account's sessions: each closes, as revoked, every
  socket the account held when the action began and every socket of a session it ended
  (`AccountSockets.mark` right before its ending, `closeEnded` once it committed); a session
  admitted after the action's commit keeps its sockets: the account's own sign-in then takes no
  turn of the account and keeps its session and its socket.
- A reset of the second factor (`application/remove-two-factor.policy.ts`) takes the key of the two-factor row the
  card showed when its button was pressed; in the account's turn it is written in one step
  (`AccountTwoFactors.reset`), so a factor that is off or is another answers 409
  `two-factor-changed` with nothing changed and nothing queued. The notice to its email in its
  language, linking to the screen that asks for a new password (`AccountMails.twoFactorRemovedJob`),
  is queued for the worker in that same step, so it goes out with the reset or not at all. Once it
  committed, still in the turn, every socket the account held when the reset began and every
  socket of a session it ended close with 4001 (`CLOSE.revoked`), as after a sign-out everywhere.

A ban, a sign-out, a reset of the second factor and a removal of the operator's own account are
refused before its turn is asked for and before anything is written.

The refusals (`console-refusal.ts`) are answered as the procedure's declared errors, each with the
status the contract gives its code: a name or an email that breaks its rule 400 (`name-required`,
`name-too-long`, `email-invalid`), an account no longer there 404 `account-gone`, an action the
account's state refuses 409 (`own-account`, `last-admin`, `email-taken`, `verified-before`,
`two-factor-changed`, `failed`), a mail past its allowance 429 `rate-limited` with the seconds to
wait in `data.retryAfter` (whole, at least one); a failure of the gateway answers 500 `internal`
without its cause, which the server logs once by its code and message. The types hold each
procedure to declaring every refusal its use case may answer.

## Surface

- Procedures (`console-procedures/`, `consoleProcedures(os, ports, onFailure)`, served under
  `/rpc/accounts/<action>` as POST with `{ "json": <input> }`; each input takes its keys and no
  other, a call past its schema 400 `bad-request`), each for an operator alone:
  - `accounts.list` with `{ q?, page, size }`: `{ accounts, total }`, page `page` (from 1) of
    `size` accounts (10, 25 or 50) whose email or shown name holds `q` (up to the `account-search`
    value's length; empty, every account), each `{ id, name, email, emailVerified, banned,
    operator, createdAt }`, `createdAt` a date; a page past the last holds none.
  - `accounts.read` with `{ id }`: `{ account }`, `{ id, name, email, emailVerified, createdAt,
    hasProfile, lastSeenAt, operator, banned, banReason, twoFactor, organisations }`, `lastSeenAt`,
    `banReason` and `twoFactor` (the key of its second factor's row) null when the account has
    none, `organisations` each `{ key, name, role }`.
  - `accounts.rename` with `{ id, name }`: done once the profile carries the name, trimmed;
    `name-required` (nothing left once trimmed) or `name-too-long` (past the `profile.name`
    field's length), `failed` for an account that has no profile yet.
  - `accounts.change-email` with `{ id, email }`: done once the mail with the change's link is on
    its way to the new email (in lower case, trimmed); `email-invalid` (no email, or past the
    `email` value's length, before any allowance is taken), `email-taken` (another account's email
    or the account's own), `rate-limited` past the account's changes within their window
    (`IDENTITY_EMAIL_CHANGES`, the contract's `email-changes`).
  - `accounts.ban` with `{ id, reason? }` (at most the `ban-reason` value's length once trimmed):
    done once the account is banned and its sessions ended, then its sockets closed with 4004;
    `own-account` for the operator's own account.
  - `accounts.unban` with `{ id }`: done once the ban is lifted; nothing ends, nothing closes.
  - `accounts.revoke-sessions` with `{ id }`: done once every session of the account not ended
    already ended (a live one `revoked`, an expired one at its expiry), then closed with 4001 every
    socket the account held when the action began and every socket of a session it ended;
    `own-account` for the operator's own account.
  - `accounts.remove-two-factor` with `{ id, factor }` (the key of the second factor's row the card
    showed): done once, in one step, the factor is off, every passkey of the account and every
    pending registration of one gone, its pending two-factor challenges and every session of it
    ended, then closed with 4001 every socket the account held when the reset began and every
    socket of a session it ended, and the notice on its way to its email; `two-factor-changed` for
    a factor that is off or is another one, nothing changed and nothing sent, `own-account` for
    the operator's own account.
  - `accounts.send-reset` with `{ id }`: done once the reset mail is on its way to the account's
    email; `rate-limited` past that email's three in a quarter of an hour.
  - `accounts.resend-verification` with `{ id }`: done once the verification mail is on its way to
    the account's email; `verified-before` for a verified email, `rate-limited` past that email's
    three in a quarter of an hour.
  - `accounts.remove` with `{ id }`: done once the account is gone, its sockets closed with 4001
    before and after its rows went, the notice on its way to the email it had; `last-admin` for the
    only admin of an organisation with other members, `own-account` for the operator's own account.
  - Each action on an account answers `account-gone` for an id no account has (of the form of an
    identity id or not), or no longer has once its turn came. A mail counts against the operator's
    address's mails as well. An action done answers 200 with no output (`{}`).
- Use cases (`application/`): `listAccounts`, `readAccount`, `renameAccount`, `changeAccountEmail`,
  `banAccount`, `unbanAccount`, `revokeAccountSessions`, `removeAccountTwoFactor`,
  `sendAccountReset`, `resendAccountVerification`, `removeAccount`, each `(ports) => (asker, input)
  => ResultAsync`.
- Services: `AccountDirectory` (`list`, `read`); `AccountBans` (`ban`, `unban`);
  `AccountTwoFactors` (`reset`); `ProfileNames` (`rename`); the refusals of a use case
  (`console-refusal.ts`); `accountSockets` and `verificationResend`, the driven adapters.
- Queries: `surql/` (the list with its count, the card, the ban and its lift, the reset of a
  second factor, the profile of an identity).
- Built by the composition root, `src/composition/root.ts` (`accountDirectory`, `accountBans`,
  `accountTwoFactors`, `profileNames`, with its `accountTurns`, `sessions`, `emailChanges`,
  `passwords`, `auth`, `mails`, `limits`, `departure`, `teardown` and `connections`); its ports and
  procedures are put together, and served, by `src/server.ts`.

## Commands

- `bun --bun vitest run src/console` in `apps/gateway` runs this module's specs, each on an
  embedded in-memory directory of its own: the services' (`account-directory.spec.ts`,
  `account-bans.spec.ts`, `profile-names.spec.ts`), the driven adapters' (`account-sockets.spec.ts`,
  `verification-resend.spec.ts`), the refusals' (`console-refusal.spec.ts`), the rules'
  (`domain/`), the use cases' (`application/*.policy.spec.ts`) and the procedures'
  (`console-procedures/procedures.spec.ts`, through the request-reply entry). `account-bans.spec.ts`
  also holds the ban's boundary against a real sign-in through the auth mount, its admission held
  while the ban commits and answered before it, and the use cases' specs run beside the auth mount
  over one directory, its turns and its limits (`__fixtures__/console-ports.ts`), so an operator's
  action meets the account's own sign-in, confirmation, reset and deletion as in the gateway;
  `bun run test` runs them with the rest. The gateway's smoke (`bun run test:db`) bans, lifts and
  signs out an account with a socket open on a stand, through the procedures.
