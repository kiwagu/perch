-- The read of `job-expired.surql`, explained.
SELECT record::id(id) AS id
FROM job
WHERE
  status = 'running'
  AND lease_until < $now
  AND kind IN $kinds
LIMIT $limit
EXPLAIN;
