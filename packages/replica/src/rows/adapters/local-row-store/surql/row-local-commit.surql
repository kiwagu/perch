-- One change of this device's rows, in one transaction. For each of $rows: the view row is
-- written again ($row.view; none deletes it), and, when $row.rebase holds, so is its base
-- ($row.base; none deletes it). Then the commands $close leave the outbox, and $append, when
-- given, joins it after every other command.
BEGIN TRANSACTION;
  FOR $row IN $rows {
    DELETE type::record($row.table, $row.id);
    IF $row.view != NONE {
      CREATE type::record($row.table, $row.id) CONTENT $row.view RETURN NONE;
    };
    IF $row.rebase {
      DELETE type::record('_row_base', [$row.table, $row.id]);
      IF $row.base != NONE {
        CREATE type::record('_row_base', [$row.table, $row.id]) CONTENT $row.base RETURN NONE;
      };
    };
  };
  DELETE _row_outbox WHERE cid IN $close;
  IF $append != NONE {
    LET $last = math::max(array::concat([0], (SELECT VALUE seq FROM _row_outbox)));
    CREATE _row_outbox CONTENT {
      seq: $last + 1,
      cid: $append.cid,
      table: $append.table,
      row: $append.id,
      entry: $append
    } RETURN NONE;
  };
COMMIT TRANSACTION;
