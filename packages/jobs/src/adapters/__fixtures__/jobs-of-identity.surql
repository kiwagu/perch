-- The ids of the jobs about account $identity.
SELECT VALUE record::id(id) FROM job WHERE identity = $identity;
