-- Deletes up to $limit jobs of $status (`done` or `gave-up`) that finished before $before, read
-- through `job_status_finished_at`, and answers how many it deleted. A recurring job's row is never
-- finished, so it is never purged.
LET $gone = (
  SELECT VALUE id
  FROM job
  WHERE
    status = $status
    AND finished_at < $before
  LIMIT $limit
);
DELETE $gone RETURN NONE;
RETURN array::len($gone);
