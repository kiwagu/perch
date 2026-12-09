-- Account $identity (its key) with email $email, verified or not ($verified).
CREATE type::record('identity', $identity) SET
  email = $email,
  email_verified = $verified,
  name = 'Ada',
  locale = 'en',
  created_at = time::now();
