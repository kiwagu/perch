-- The account of identity $identity (its key) for an operator, read in one snapshot, or NONE when
-- no account has it: its email, whether it is verified, when it was made, its platform role, its
-- ban and the reason given, whether it has a profile and its shown name (the profile's, or the
-- name it signed up with while it has none), when one of its devices was last seen, the key of
-- its second factor's row while the factor is on, and its organisations with its role in each,
-- by key.
--
-- The second factor counts as on while the account's flag is on and its row is confirmed: a key
-- still waiting for its code is no factor yet, and a factor turned off and on anew has a new row.
--
-- Last seen is the latest among its session rows still kept, ended ones included (they stay until
-- swept), as the admission takes it (`time::max`); a sign-in still waiting for its admission was
-- never handed to its device, and an account never signed in has none. An organisation still
-- provisioning is nobody's yet; the order names the projected `key`, as the rows it sorts no
-- longer hold `tenant`.
BEGIN TRANSACTION;
  LET $account = type::record('identity', $identity);
  LET $row = (
    SELECT
      email,
      email_verified,
      name,
      created_at,
      role,
      banned,
      ban_reason,
      two_factor_enabled
    FROM ONLY $account
  );
  LET $factor = IF $row.two_factor_enabled = true {
    (
      SELECT VALUE record::id(id)
      FROM two_factor
      WHERE
        identity = $identity
        AND verified = true
      LIMIT 1
    )[0];
  } ELSE {
    NONE;
  };
  LET $profile = (
    SELECT VALUE name
    FROM profile
    WHERE identity = $account
    LIMIT 1
  )[0];
  LET $seen = (
    SELECT VALUE last_seen_at
    FROM device_session
    WHERE
      identity = $identity
      AND pending = false
  );
  LET $organisations = (
    SELECT
      role,
      tenant.key AS key,
      tenant.name AS name
    FROM membership
    WHERE
      identity = $account
      AND tenant.status = 'ready'
    ORDER BY key
  );
  RETURN IF $row = NONE {
    NONE;
  } ELSE {
    {
      id: $account,
      email: $row.email,
      email_verified: $row.email_verified,
      name: $profile ?? $row.name,
      has_profile: $profile != NONE,
      created_at: $row.created_at,
      last_seen: IF array::len($seen) = 0 {
        NONE;
      } ELSE {
        time::max($seen);
      },
      role: $row.role,
      banned: $row.banned,
      ban_reason: $row.ban_reason,
      two_factor: $factor,
      organisations: $organisations,
    };
  };
COMMIT TRANSACTION;
