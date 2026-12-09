-- Resets the second factor of the account of identity $identity (its key) at $now, in one
-- transaction, for an operator whose card showed the factor whose two-factor row has key $factor:
-- only while the account's factor is on and that confirmed row is still its own. Then the flag
-- goes off, the account's two-factor rows go (its key and its backup codes), every passkey of it
-- and every pending registration of one go (the rows of `verification` whose JSON value names the
-- identity as `userData.id`), its pending two-factor challenges end with the rows counting their
-- codes (`fn::two_factor_challenges_end`), and every session of it not ended already ends at $now:
-- a live one with `revoked` as its reason for its device's next hello, an expired one at its
-- expiry, as an operator's sign-out everywhere ends them. So the check and every removal are one
-- step: a factor turned off, or off and on anew, before it commits answers `changed` with nothing
-- done, and one after it is a new factor the reset never touched. Answers `{ outcome, ended }`:
-- `reset` with the key of every session it marked, whose sockets its caller closes together with
-- every socket the account held before the reset began (a registry mark taken right before it), so
-- a session signed in once it committed keeps its own; `changed`, or `gone` when no account has
-- the identity, each with none and changing nothing. A failure of any write leaves all of them
-- undone.
-- With the reset, the job of its notice $job is queued (`fn::job_enqueue`; NONE queues nothing), so
-- the notice goes out once, with the reset or not at all.
BEGIN TRANSACTION;
  LET $account = type::record('identity', $identity);
  LET $on = (
    SELECT VALUE two_factor_enabled
    FROM ONLY $account
  ) = true;
  LET $read = array::len((
    SELECT VALUE id
    FROM two_factor
    WHERE
      identity = $identity
      AND verified = true
      AND id = type::record('two_factor', $factor)
  )) > 0;
  LET $outcome = IF !record::exists($account) {
    'gone';
  } ELSE IF $on AND $read {
    'reset';
  } ELSE {
    'changed';
  };
  IF $outcome = 'reset' {
    UPDATE $account SET
      two_factor_enabled = false,
      updated_at = $now
    RETURN NONE;
    DELETE two_factor WHERE identity = $identity RETURN NONE;
    DELETE passkey WHERE identity = $identity RETURN NONE;
    DELETE verification
    WHERE string::contains(`value`, string::concat('"userData":{"id":"', $identity, '"'))
    RETURN NONE;
    fn::two_factor_challenges_end($identity);
  };
  LET $ended = IF $outcome = 'reset' {
    (
      UPDATE device_session SET
        ended_reason = IF expires_at > $now {
          'revoked';
        } ELSE {
          ended_reason;
        },
        ended_at = ended_at ?? time::min([expires_at, $now]),
        expires_at = time::min([expires_at, $now])
      WHERE
        identity = $identity
        AND ended_at = NONE
      RETURN VALUE id
    )
  } ELSE {
    []
  };
  IF $outcome = 'reset' {
    fn::job_enqueue($job);
  };
  RETURN { outcome: $outcome, ended: $ended };
COMMIT TRANSACTION;
