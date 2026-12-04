-- An identity a private region belongs to: a write of the server's own into the region needs it.
CREATE type::record('identity', $key) SET
  email = $email,
  name = $name
RETURN NONE;
