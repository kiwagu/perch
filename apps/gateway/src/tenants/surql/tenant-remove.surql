-- Organisation $tenant goes whole, in one transaction: its database $database, every
-- membership and every invitation of it, then its directory row; the revision of the memberships
-- of each identity that belonged to it advances. Nothing changes for an organisation already gone.
BEGIN TRANSACTION;
  REMOVE DATABASE IF EXISTS $database;
  FOR $member IN (
    SELECT VALUE identity
    FROM membership
    WHERE tenant = $tenant
  ) {
    UPSERT type::record('membership_revision', [$member]) SET
      revision += 1
    RETURN NONE;
  };
  DELETE membership WHERE tenant = $tenant RETURN NONE;
  DELETE invitation WHERE tenant = $tenant RETURN NONE;
  DELETE $tenant RETURN NONE;
COMMIT TRANSACTION;
