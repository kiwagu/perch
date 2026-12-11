-- How many commands of rows wait in a device's outbox.
SELECT count() FROM _row_outbox GROUP ALL;
