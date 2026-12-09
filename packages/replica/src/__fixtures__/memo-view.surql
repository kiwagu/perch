-- The view row of memo $id, as the shapes read it.
SELECT * FROM ONLY type::record('memo', $id);
