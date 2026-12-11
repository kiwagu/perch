-- Beside organisation-memberships.surql: dan, who belongs to no organisation yet, an invitation of
-- dan into beta, and delta, an organisation dan created that is still provisioning.
CREATE identity:dan SET
  email = 'dan@example.test',
  name = 'Dan',
  locale = 'en';
CREATE invitation:inv SET
  tenant = tenant:beta,
  email = 'dan@example.test',
  role = 'member',
  inviter = identity:bob,
  token = 'h',
  expires_at = time::now() + 1d;
CREATE tenant:delta SET
  key = 'delta',
  name = 'Delta',
  database = 't_delta',
  status = 'provisioning',
  created_by = identity:dan;
CREATE membership SET
  identity = identity:dan,
  tenant = tenant:delta,
  role = 'admin';
