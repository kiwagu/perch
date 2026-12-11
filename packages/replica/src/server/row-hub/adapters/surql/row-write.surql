-- Writes row $id of table $table for identity $identity, in one transaction. The peers of its
-- stamps and documents ($peers) bind to the identity in region $region, as a region batch binds
-- them: one bound to another identity, or the server's own ($server_peer), refuses the whole
-- write. A create ($create) makes the row from $content at version 1, the fields it leaves unset
-- taking their defaults; any other write needs the row, merges $content into it and moves its
-- version one past the stored one. The version is the column $version names. The table's ASSERTs
-- judge the merged row. Its last statement answers the row as the transaction left it, so the
-- write's post-state needs no read after it.
BEGIN TRANSACTION;
  FOR $peer IN $peers {
    IF $peer = $server_peer {
      THROW string::concat('peer:', $peer);
    };
    LET $bound = (
      SELECT VALUE identity FROM ONLY type::record('_replica_peer', [$region, $peer])
    );
    IF $bound != NONE AND $bound != $identity {
      THROW string::concat('peer:', $peer);
    };
    IF $bound = NONE {
      CREATE type::record('_replica_peer', [$region, $peer]) SET
        region = $region,
        peer = $peer,
        identity = $identity;
    };
  };
  LET $row = type::record($table, $id);
  IF $create {
    CREATE $row CONTENT object::extend($content, object::from_entries([[$version, 1]]))
    RETURN NONE;
  } ELSE {
    IF !record::exists($row) {
      THROW string::concat('absent:', <string> $row);
    };
    LET $next = (SELECT * FROM ONLY $row)[$version] + 1;
    UPDATE $row MERGE object::extend($content, object::from_entries([[$version, $next]]))
    RETURN NONE;
  };
  SELECT * FROM ONLY $row;
COMMIT TRANSACTION;
