/**
 * The `INVITATIONS` port over the gateway's routes: an invitation the account accepts is its
 * membership on this device at once, as an organisation it creates is, without waiting for the
 * gateway to tell the channel; the list it is answered with is adopted only into the space that
 * asked (the adopter is taken before the request) and only when it is newer than the list saved.
 * Reading,
 * listing and declining change no membership.
 */

import { ResultAsync } from 'neverthrow'

import type { InvitationsPort } from '../platform/invitations.port'

import type { InvitationsApi } from './invitations-api'
import type { MembershipsHolder } from './organisations'

/**
 * `api` with the accept adopting its membership: the accept answers once the session took it in
 * (its organisation database opened), so whoever selects the organisation then finds it.
 */
export function createInvitations(
  api: InvitationsApi,
  session: MembershipsHolder,
): InvitationsPort {
  return {
    read: (token) => api.read(token),
    mine: () => api.mine(),
    accept: (invitation) => {
      const adopt = session.membershipAdopter()

      return api
        .accept(invitation)
        .andThen((joined) =>
          ResultAsync.fromSafePromise(adopt(joined)).map(() => joined.membership),
        )
    },
    decline: (invitation) => api.decline(invitation),
  }
}
