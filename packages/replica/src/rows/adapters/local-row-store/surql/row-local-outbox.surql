-- This device's pending commands on rows, in the order they were written.
SELECT seq, entry FROM _row_outbox ORDER BY seq;
