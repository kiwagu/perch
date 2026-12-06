-- The read of `job-purge.surql`, explained.
SELECT VALUE id
FROM job
WHERE
  status = $status
  AND finished_at < $before
LIMIT $limit
EXPLAIN;
