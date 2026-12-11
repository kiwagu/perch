-- Account $identity (its key) with email $email, as a mail about it needs it to exist.
CREATE type::record('identity', $identity) SET
  email = $email,
  name = 'Ann',
  locale = 'en',
  created_at = time::now();
