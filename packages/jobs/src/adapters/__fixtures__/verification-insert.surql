-- A verification row $id holding `a`, the state the transition fixture moves from.
CREATE type::record('verification', $id) SET
  identifier = 'fixture',
  `value` = 'a',
  expires_at = time::now() + 1h;
