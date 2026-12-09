-- What this device holds of row $id of table $table: its base, if the server confirmed it, and
-- its pending commands in the order they were written.
RETURN {
  base: (
    SELECT *
    FROM ONLY type::record('_row_base', [$table, $id])
  ),
  pending: (
    SELECT
      seq,
      entry
    FROM _row_outbox
    WHERE
      table = $table
      AND row = $id
    ORDER BY seq
  ),
};
