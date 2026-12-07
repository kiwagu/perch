-- Account $identity (its key) with email $email, made unless it exists, as a mail about it needs
-- it to exist.
IF !record::exists(type::record('identity', $identity)) {
  CREATE type::record('identity', $identity) SET
    email = $email,
    name = 'Ann',
    locale = 'en',
    created_at = time::now();
};
