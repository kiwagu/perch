-- Inserts each of $drafts unless a row with its id exists, in one transaction: a recurring job's
-- row, which every worker seeds at its start, stays one row however many start.
BEGIN TRANSACTION;
  FOR $draft IN $drafts {
    INSERT IGNORE INTO job {
      id: type::record('job', $draft.id),
      kind: $draft.kind,
      payload: $draft.payload,
      key: $draft.key,
      status: 'waiting',
      run_at: $draft.run_at,
    };
  };
COMMIT TRANSACTION;
