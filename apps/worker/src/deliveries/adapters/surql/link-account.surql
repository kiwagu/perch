-- The account a verification link names, identity $identity (its key): its email and whether it is
-- verified, or NONE when it is gone.
SELECT email, email_verified FROM ONLY type::record('identity', $identity);
