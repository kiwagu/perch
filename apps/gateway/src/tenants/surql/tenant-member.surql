-- The membership identity $identity holds in organisation $tenant, with its role and its generation
-- (the instant and the id the directory created it with), or NONE when it holds none.
SELECT
  role,
  { at: <string> created_at, id: record::id(id) } AS generation
FROM ONLY membership
WHERE
  tenant = $tenant
  AND identity = $identity
LIMIT 1;
