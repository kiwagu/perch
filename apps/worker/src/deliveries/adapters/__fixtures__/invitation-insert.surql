-- Invitation $id (its key), its link carrying $link_token until $expires_at.
CREATE type::record('invitation', $id) SET
  tenant = type::record('tenant', 'fixture'),
  email = 'invited@example.test',
  role = 'member',
  inviter = type::record('identity', 'fixture'),
  token = $link_token,
  expires_at = $expires_at;
