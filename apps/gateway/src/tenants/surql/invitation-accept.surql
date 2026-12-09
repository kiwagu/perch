-- Identity $identity accepts invitation $invitation to organisation $tenant: it joins with role
-- $role, the invitation is spent and the revision of its memberships advances, in one
-- transaction. The unique index refuses a second membership of the pair, and then nothing is
-- written and the invitation stays.
BEGIN TRANSACTION;
  CREATE type::record('membership', $id) SET
    identity = $identity,
    tenant = $tenant,
    role = $role
  RETURN NONE;
  DELETE type::record('invitation', $invitation) RETURN NONE;
  UPSERT type::record('membership_revision', [$identity]) SET
    revision += 1
  RETURN NONE;
COMMIT TRANSACTION;
