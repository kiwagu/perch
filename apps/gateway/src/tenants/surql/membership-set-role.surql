-- Identity $identity holds role $role in organisation $tenant from now on, and the revision of its
-- memberships advances, in one transaction; nothing else changes for one that is no member.
BEGIN TRANSACTION;
  UPDATE membership SET
    role = $role
  WHERE
    identity = $identity
    AND tenant = $tenant
  RETURN NONE;
  UPSERT type::record('membership_revision', [$identity]) SET
    revision += 1
  RETURN NONE;
COMMIT TRANSACTION;
