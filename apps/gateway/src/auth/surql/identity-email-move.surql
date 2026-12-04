-- Changes the email of identity $identity (its key) from $from to $to, both in lower case, marks
-- it verified, and ends every reset link and the pending deletion of the account of the identity,
-- which went to the old email, and its pending two-factor challenges with the rows counting their
-- codes (`fn::two_factor_challenges_end`), each answered to a password step of the old email, as
-- one transaction: answers the new email, or NONE, nothing changed, when the identity is gone or
-- its email is no longer $from. The new email is verified since its confirmation link was opened
-- from its mailbox: an account whose own email never was (a change an operator asked for) signs in
-- with the new one from then on.
-- With the move, the job of the notice to the old email $job is queued (`fn::job_enqueue`; NONE
-- queues nothing), so the notice goes out once, with the move or not at all.
BEGIN TRANSACTION;
LET $moved = (
  UPDATE ONLY type::record('identity', $identity) SET
    email = $to,
    email_verified = true,
    updated_at = time::now()
  WHERE email = $from
  RETURN VALUE email
);
IF $moved != NONE {
  DELETE verification
  WHERE
    `value` = $identity
    AND string::starts_with(identifier, 'reset-password:')
  RETURN NONE;
  DELETE verification WHERE identifier = string::concat('delete-account:', $identity) RETURN NONE;
  fn::two_factor_challenges_end($identity);
  fn::job_enqueue($job);
};
RETURN $moved;
COMMIT TRANSACTION;
