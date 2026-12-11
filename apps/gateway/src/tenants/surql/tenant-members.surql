-- Every membership of organisation $tenant: its identity, its role and its generation (the instant
-- and the id the directory created it with).
SELECT
  record::id(identity) AS identity,
  role,
  { at: <string> created_at, id: record::id(id) } AS generation
FROM membership
WHERE tenant = $tenant;
