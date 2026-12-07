-- A change that moves verification $id from `a` to `b` once, enqueuing $job only when it moved:
-- a second run finds nothing to move and adds nothing. Answers whether it moved, from the RETURN
-- second to last, as the gateway's transactions answer.
BEGIN TRANSACTION;
  LET $moved = (
    UPDATE type::record('verification', $id) SET `value` = 'b'
    WHERE `value` = 'a'
    RETURN VALUE id
  );
  IF array::len($moved) > 0 {
    fn::job_enqueue($job);
  };
  RETURN array::len($moved) > 0;
COMMIT TRANSACTION;
