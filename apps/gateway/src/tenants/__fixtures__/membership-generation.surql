-- The generation of the membership of identity $identity in organisation $tenant, as the
-- directory holds it: its id and its creation instant as text.
SELECT
  record::id(id) AS id,
  <string> created_at AS at
FROM membership
WHERE
  identity = $identity
  AND tenant = $tenant;
