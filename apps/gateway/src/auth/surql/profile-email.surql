-- The email identity $identity (its key) has now, and the key and the email of its profile as the
-- directory holds them once a device's start reached the identity's private region (NONE before),
-- or NONE when the identity is gone.
--
-- The profile is found by the identity's record, which the key names, so the read goes through the
-- profile's identity index: a read matched on the outer row (`$parent.id`) takes no index and reads
-- every profile, and every hello of every device runs this statement.
SELECT
  email,
  (
    SELECT VALUE record::id(id)
    FROM profile
    WHERE identity = type::record('identity', $identity)
    LIMIT 1
  )[0] AS profile,
  (
    SELECT VALUE email
    FROM profile
    WHERE identity = type::record('identity', $identity)
    LIMIT 1
  )[0] AS profile_email
FROM ONLY type::record('identity', $identity);
