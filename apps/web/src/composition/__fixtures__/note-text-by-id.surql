-- The text of the note $id as a database holds it, or NONE.
SELECT VALUE text FROM ONLY type::record('note', $id);
