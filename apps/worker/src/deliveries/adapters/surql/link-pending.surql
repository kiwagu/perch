-- The pending row kept under $identifier (a reset link's, or an account's change of email or
-- deletion) of account $identity (its key): what it holds and when it expires, or NONE when no row
-- is kept under it or the account is gone. The account is read in the same statement, so a row a
-- teardown did not see (asked while the teardown ran) never makes a link of a removed account live.
SELECT `value`, expires_at
FROM ONLY verification
WHERE
  identifier = $identifier
  AND record::exists(type::record('identity', $identity))
LIMIT 1;
