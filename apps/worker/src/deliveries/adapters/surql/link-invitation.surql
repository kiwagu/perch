-- Invitation $invitation (its key): the token its link carries and when it expires, or NONE when
-- it is gone (accepted, withdrawn or replaced).
SELECT token, expires_at FROM ONLY type::record('invitation', $invitation);
