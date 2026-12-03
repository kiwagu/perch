-- Sets the second-factor flag of identity $identity (its key) to $enabled and nothing else, whatever
-- its two-factor row holds: a state no route writes, for the specs that hold the card's read and
-- the reset to the flag and to a confirmed row, each on its own.
UPDATE type::record('identity', $identity) SET
  two_factor_enabled = $enabled
RETURN NONE;
