-- The organisations identity $identity belongs to, with its role in each and the generation of its
-- membership (the instant and the id the directory created it with), by key, and the revision of
-- its memberships, read in one transaction; an organisation still provisioning is nobody's yet.
-- The order names the projected `key`: the rows it sorts no longer hold `tenant`.
BEGIN TRANSACTION;
  LET $memberships = (
    SELECT
      role,
      tenant.id AS id,
      tenant.key AS key,
      tenant.name AS name,
      { at: <string> created_at, id: record::id(id) } AS generation
    FROM membership
    WHERE
      identity = $identity
      AND tenant.status = 'ready'
    ORDER BY key
  );
  LET $revision = (
    SELECT VALUE revision
    FROM type::record('membership_revision', [$identity])
  )[0];
  RETURN { memberships: $memberships, revision: $revision ?? 0 };
COMMIT TRANSACTION;
