-- Whether row $id of table $table was deleted.
RETURN record::exists(type::record('_row_tombstone', [$table, $id]));
