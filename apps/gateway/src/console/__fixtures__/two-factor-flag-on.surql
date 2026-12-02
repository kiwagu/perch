-- Turns the second-factor flag of identity $identity (its key) on and nothing else, whatever its
-- two-factor row holds: a state no route writes, for the specs that hold the card's read and the
-- reset to a confirmed row as well as to the flag.
UPDATE type::record('identity', $identity) SET
  two_factor_enabled = true
RETURN NONE;
