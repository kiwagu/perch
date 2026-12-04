-- The keys of every job of kind $kind, in no particular order.
SELECT VALUE key FROM job WHERE kind = $kind;
