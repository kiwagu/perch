-- Identity $identity leaves organisation $tenant, and the revision of its memberships advances,
-- in one transaction; nothing else changes when it was no member.
BEGIN TRANSACTION;
  DELETE membership
  WHERE
    identity = $identity
    AND tenant = $tenant
  RETURN NONE;
  UPSERT type::record('membership_revision', [$identity]) SET
    revision += 1
  RETURN NONE;
COMMIT TRANSACTION;
