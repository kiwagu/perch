-- The memberships of identity $identity in organisations of any status, each with what its
-- departure needs: the organisation's id, key, database and status, the identity's role there,
-- and how many memberships the organisation has and how many of them are admins, the
-- identity's own among both. The order names the projected `key`.
--
-- Each count reads in a block that binds the organisation first, so it goes through the
-- memberships' organisation index: a read matched on the outer row (`$parent.tenant`) takes no
-- index and reads the memberships of every organisation.
SELECT
  tenant,
  tenant.key AS key,
  tenant.database AS database,
  tenant.status AS status,
  role,
  {
    LET $organisation = tenant;
    RETURN array::len(
      (
        SELECT VALUE id
        FROM membership
        WHERE tenant = $organisation
      )
    );
  } AS members,
  {
    LET $organisation = tenant;
    RETURN array::len(
      (
        SELECT VALUE id
        FROM membership
        WHERE
          tenant = $organisation
          AND role = 'admin'
      )
    );
  } AS admins
FROM membership
WHERE identity = $identity
ORDER BY key;
