-- The read of `job-claim.surql`, explained.
SELECT VALUE id
FROM job
WHERE
  status = 'waiting'
  AND run_at <= $now
  AND kind IN $kinds
ORDER BY run_at
LIMIT $limit
EXPLAIN;
