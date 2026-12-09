-- The revision of each identity's memberships: a counter the gateway advances in the same
-- transaction as every change of that identity's memberships, and reads in the same transaction
-- as every list of them. A device applies a list only when its revision is greater than the last
-- one it applied, so a list read before a change never replaces one read after it. One row per
-- identity, `membership_revision:[<identity>]`. Server-only: no record user reads or writes it.

-- @replicate none
DEFINE TABLE OVERWRITE membership_revision SCHEMAFULL
  PERMISSIONS
    FOR select, create, update, delete NONE;

DEFINE FIELD OVERWRITE revision ON membership_revision TYPE int DEFAULT 0;
