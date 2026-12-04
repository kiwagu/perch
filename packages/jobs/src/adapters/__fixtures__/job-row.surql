-- One job as its row holds it, or NONE when there is none.
SELECT
  record::id(id) AS id,
  kind,
  payload,
  key,
  status,
  run_at,
  failures,
  expiries,
  generation,
  lease_until,
  last_error,
  finished_at
FROM ONLY type::record('job', $id);
