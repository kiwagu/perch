-- Up to $limit running jobs whose lease passed by $now (one scan of `job_status_lease_until`): their
-- attempt was lost with nothing recorded, and the worker takes them back.
SELECT
  record::id(id) AS id,
  kind,
  generation,
  failures,
  expiries
FROM job
WHERE
  status = 'running'
  AND lease_until < $now
LIMIT $limit;
