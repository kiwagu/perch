-- The fixture table `memo` of the replica's own specs: a table delivered by rows, as a model's
-- `@read` table is, with its mechanism columns (the version, the stamps, the body's document).
-- It stands beside the tenant schema, so no spec of the engine depends on a product table.
DEFINE TABLE OVERWRITE memo SCHEMAFULL PERMISSIONS NONE;

DEFINE FIELD OVERWRITE author ON memo TYPE record<member> READONLY;
DEFINE FIELD OVERWRITE body ON memo TYPE string
  ASSERT string::len($value) > 0
  AND string::len($value) <= 2000;
DEFINE FIELD OVERWRITE tag ON memo TYPE option<string>;
DEFINE FIELD OVERWRITE created_at ON memo TYPE datetime
  DEFAULT time::now()
  READONLY;
DEFINE FIELD OVERWRITE row_version ON memo TYPE int DEFAULT 0;
DEFINE FIELD OVERWRITE row_stamps ON memo TYPE option<object> FLEXIBLE;
DEFINE FIELD OVERWRITE body_doc ON memo TYPE option<bytes>;
