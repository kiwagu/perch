-- Identity $identity accepts invitation $invitation to organisation $tenant: it joins with role
-- $role, the invitation is spent and the revision of its memberships advances, in one
-- transaction, which returns the organisations the identity then belongs to and that revision,
-- as `memberships-of.surql` reads them. The unique index refuses a second membership of the
-- pair, and then nothing is written and the invitation stays.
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
