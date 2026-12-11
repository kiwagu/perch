-- Clears the view rows of the tables delivered by rows ($tables) and their bases, in one
-- transaction; the outbox stays for its replay.
BEGIN TRANSACTION;
  FOR $table IN $tables {
    DELETE type::table($table);
  };
  DELETE _row_base;
COMMIT TRANSACTION;
