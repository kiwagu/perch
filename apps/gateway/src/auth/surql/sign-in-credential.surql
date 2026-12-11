-- The identity (its key) whose email is $email, in any case, the hash on its credential row,
-- whether it is banned, whether its second factor is on, the name and the language it signed up
-- with, and whether it has started (its profile and its settings both reached the directory
-- through its private region), or NONE when no account has the email: what a sign-in reads before
-- Better Auth checks the password and again once Better Auth wrote the session or its challenge,
-- and a verification likewise.
--
-- The identity's rows are read in blocks that bind its record first, so each read goes through
-- its table's identity index: a read matched on the outer row (`$parent.id`) takes no index and
-- can read every row of its table, and every sign-in by password runs this statement two or three
-- times.
SELECT
  record::id(id) AS identity,
  banned,
  two_factor_enabled ?? false AS second_factor,
  name,
  locale,
  {
    LET $identity = id;
    RETURN (
      SELECT VALUE password
      FROM account
      WHERE
        identity = record::id($identity)
        AND provider_id = 'credential'
      LIMIT 1
    )[0];
  } AS hash,
  {
    LET $identity = id;
    RETURN array::len(
      (
        SELECT VALUE id
        FROM profile
        WHERE identity = $identity
        LIMIT 1
      )
    ) > 0
    AND array::len(
      (
        SELECT VALUE id
        FROM settings
        WHERE identity = $identity
        LIMIT 1
      )
    ) > 0;
  } AS started
FROM ONLY identity
WHERE email = string::lowercase($email)
LIMIT 1;
