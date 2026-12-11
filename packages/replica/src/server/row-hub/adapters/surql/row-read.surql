-- The row $id of table $table, its mechanism columns included; none when it is absent.
SELECT * FROM ONLY type::record($table, $id);
