-- The organisation's database holds its schema and its first member: it is ready for use, and
-- its memberships are listed from now on, so the revision of each member's memberships advances
-- in the same transaction.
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
COMMIT TRANSACTION;
