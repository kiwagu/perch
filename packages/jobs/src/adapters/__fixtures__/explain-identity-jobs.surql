-- The read of the jobs of account $identity, as the account's teardown deletes them, explained.
SELECT VALUE id FROM job WHERE identity = $identity EXPLAIN;
