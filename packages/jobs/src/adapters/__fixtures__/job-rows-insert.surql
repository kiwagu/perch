-- Test rows of the `job` table, each written as a worker or a source would leave it; a field a row
-- leaves out takes the table's default or NONE.
FOR $row IN $rows {
  CREATE type::record('job', $row.id) SET
    kind = $row.kind,
    payload = $row.payload ?? {},
    key = $row.key,
    status = $row.status ?? 'waiting',
    run_at = $row.run_at,
    failures = $row.failures ?? 0,
    expiries = $row.expiries ?? 0,
    generation = $row.generation,
    lease_until = $row.lease_until,
    last_error = $row.last_error,
    finished_at = $row.finished_at
  RETURN NONE;
};
