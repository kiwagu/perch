-- Up to $limit running jobs of the kinds in $kinds whose lease passed by $now (one scan of
-- `job_status_lease_until`): their attempt was lost with nothing recorded, and the worker takes them
-- back. A kind this worker has no handler for is left to a worker that has one, which knows the
-- payload's token fields to clear if the job gives up.
SELECT
  record::id(id) AS id,
  kind,
  payload,
  generation,
  failures,
  expiries
FROM job
WHERE
  status = 'running'
  AND lease_until < $now
  AND kind IN $kinds
LIMIT $limit;
