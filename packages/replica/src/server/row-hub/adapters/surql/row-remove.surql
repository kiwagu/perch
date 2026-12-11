-- Deletes row $id of table $table and leaves its tombstone, in one transaction.
BEGIN TRANSACTION;
  DELETE type::record($table, $id) RETURN NONE;
  UPSERT type::record('_row_tombstone', [$table, $id]) SET
    table = $table,
    row = $id
  RETURN NONE;
COMMIT TRANSACTION;
