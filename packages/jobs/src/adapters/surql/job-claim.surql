-- Claims up to $limit waiting jobs of the kinds in $kinds that are due at $now, the earliest due
-- first (one scan of `job_status_run_at`), and holds each until $lease_until under a new random
-- generation of its own: only the attempt that holds that generation can end the job. The update
-- checks `waiting` again, so a job another worker claimed meanwhile is left to it; two claims that
-- write the same job at once conflict, and the caller retries the statement.
UPDATE (
  SELECT VALUE id
  FROM job
  WHERE
    status = 'waiting'
    AND run_at <= $now
    AND kind IN $kinds
  ORDER BY run_at
  LIMIT $limit
) SET
  status = 'running',
  generation = <string> rand::uuid(),
  lease_until = $lease_until
WHERE status = 'waiting'
RETURN record::id(id) AS id,
kind,
payload,
generation,
failures,
expiries;
