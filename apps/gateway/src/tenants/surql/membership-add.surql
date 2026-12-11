-- Identity $identity joins organisation $tenant with role $role, and the revision of its
-- memberships advances, in one transaction; the unique index refuses a second membership of the
-- same pair, and then nothing is written.
BEGIN TRANSACTION;
  CREATE type::record('membership', $id) SET
    identity = $identity,
    tenant = $tenant,
    role = $role
  RETURN NONE;
  UPSERT type::record('membership_revision', [$identity]) SET
    revision += 1
  RETURN NONE;
COMMIT TRANSACTION;
