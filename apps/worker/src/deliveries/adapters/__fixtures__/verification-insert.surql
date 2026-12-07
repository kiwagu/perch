-- A pending row kept under $identifier, holding $value until $expires_at.
CREATE verification SET
  identifier = $identifier,
  `value` = $value,
  expires_at = $expires_at;
