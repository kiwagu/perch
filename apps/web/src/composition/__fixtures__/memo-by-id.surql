-- The memo $id as the gateway stub's database holds it, with its version, or NONE.
SELECT
  body,
  tag,
  row_version
FROM ONLY type::record('memo', $id);
