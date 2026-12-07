-- Every mail queued for the worker (`send.email`), oldest first: its payload and when it was queued.
SELECT
  record::id(id) AS id,
  payload,
  created_at
FROM job
WHERE kind = 'send.email'
ORDER BY created_at, id;
