-- The organisation's database holds its schema and its first member: it is ready for use, and
-- its memberships are listed from now on, so the revision of each member's memberships advances
-- in the same transaction, which returns the organisations its creator then belongs to and the
-- creator's revision, as `memberships-of.surql` reads them.
BEGIN TRANSACTION;
  UPDATE type::record('tenant', $id) SET status = 'ready' RETURN NONE;
  FOR $member IN (
    SELECT VALUE identity
    FROM membership
    WHERE tenant = type::record('tenant', $id)
  ) {
    UPSERT type::record('membership_revision', [$member]) SET
      revision += 1
    RETURN NONE;
  };
  LET $creator = (
    SELECT VALUE created_by
    FROM ONLY type::record('tenant', $id)
  );
  LET $memberships = (
    SELECT
      role,
      tenant.id AS id,
      tenant.key AS key,
      tenant.name AS name,
      { at: <string> created_at, id: record::id(id) } AS generation
    FROM membership
    WHERE
      identity = $creator
      AND tenant.status = 'ready'
    ORDER BY key
  );
  LET $revision = (
    SELECT VALUE revision
    FROM type::record('membership_revision', [$creator])
  )[0];
  RETURN { memberships: $memberships, revision: $revision ?? 0 };
COMMIT TRANSACTION;
