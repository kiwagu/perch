-- Whether this device's table $table takes $view as its row $id, nothing kept either way: the
-- row is written in a transaction a THROW always ends. The table's refusal fails the CREATE
-- first; `view-taken`, thrown after it, means the table took the row.
BEGIN TRANSACTION;
  DELETE type::record($table, $id);
  CREATE type::record($table, $id) CONTENT $view RETURN NONE;
  THROW 'view-taken';
COMMIT TRANSACTION;
