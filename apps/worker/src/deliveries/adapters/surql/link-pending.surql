-- The pending row kept under $identifier (a reset link's, or an account's change of email or
-- deletion): what it holds and when it expires, or NONE when no row is kept under it.
SELECT `value`, expires_at FROM ONLY verification WHERE identifier = $identifier LIMIT 1;
