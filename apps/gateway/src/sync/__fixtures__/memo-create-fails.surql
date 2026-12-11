-- The database of an organisation fails every create of a memo, as a database that went down
-- would: the write's transaction ends in an error no schema rule names.
DEFINE EVENT OVERWRITE down ON memo
  WHEN $event = 'CREATE'
  THEN {
    THROW 'the database is down';
  };
