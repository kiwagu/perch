-- What this device holds of its rows as the server confirmed them: each base's version and form.
SELECT
  table,
  row,
  version,
  form
FROM _row_base;
