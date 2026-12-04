-- Ends an attempt of job $id in one transaction, only while the job is still running under the
-- attempt's $generation: it takes the next state ($status, $run_at, the counters, $last_error,
-- $finished_at), its payload is replaced by $payload when one is given, the lease is released, and
-- each of $children is inserted unless a row with its id exists. When the job is no longer running
-- under that generation (another attempt took it, or it is gone), the transaction throws
-- `jobs:FENCED` and nothing of it is kept, the children with it.
BEGIN TRANSACTION;
  LET $ended = UPDATE type::record('job', $id) SET
    status = $status,
    run_at = $run_at ?? run_at,
    failures = $failures,
    expiries = $expiries,
    last_error = $last_error,
    finished_at = $finished_at,
    payload = $payload ?? payload,
    generation = NONE,
    lease_until = NONE
  WHERE
    status = 'running'
    AND generation = $generation
  RETURN id;
  IF array::len($ended) = 0 {
    THROW 'jobs:FENCED';
  };
  FOR $child IN $children {
    INSERT IGNORE INTO job {
      id: type::record('job', $child.id),
      kind: $child.kind,
      payload: $child.payload,
      key: $child.key,
      status: 'waiting',
      run_at: $child.run_at,
    };
  };
COMMIT TRANSACTION;
