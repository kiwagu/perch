import { type Result, ResultAsync } from 'neverthrow'

import { type DataError, dataError, type LocalDb, recordId, tenantRegionId } from '@workspace/data'
import type { IdentityId } from '@workspace/ids'

import { type Tenant, writing } from '../organisation-rows'
import membershipRemoveStatement from '../surql/membership-remove.surql'
import type { TenantMembers } from '../tenant-members'

import type { MembershipListeners } from './listeners'

export interface OrganisationRemovalOptions {
  /** The directory database, opened as the gateway's namespace user. */
  readonly directory: LocalDb
  readonly members: TenantMembers
  readonly listeners: MembershipListeners
  /**
   * Takes the region of an organisation an identity was removed from from that identity's open
   * connections at once; resolves once none of them may name it any more.
   */
  readonly revoke: (identity: IdentityId, region: string) => Promise<void>
}

/**
 * The removal of a member by an admin. Once the directory's membership is gone the
 * organisation's region is taken from the identity's open connections, before anything else can
 * fail; then its member row leaves the organisation's database. Its listeners hear its
 * memberships after the organisation's turn (`tell`), the telling whatever the delete's outcome,
 * and the delete's outcome answering: a telling that fails is retold later and fails nothing. It happens at every removal, also of an
 * identity that was no member: asking again after a failed delete revokes and tells again, and
 * completes the removal.
 */
export class OrganisationRemoval {
  readonly #directory: LocalDb
  readonly #members: TenantMembers
  readonly #listeners: MembershipListeners
  readonly #revoke: OrganisationRemovalOptions['revoke']

  constructor(options: OrganisationRemovalOptions) {
    this.#directory = options.directory
    this.#members = options.members
    this.#listeners = options.listeners
    this.#revoke = options.revoke
  }

  /**
   * Takes `identity` out of the organisation: answers the member row's delete, which the telling
   * (`tell`), after the organisation's turn, answers in turn; a failure before it fails the removal.
   */
  remove(tenant: Tenant, identity: IdentityId): ResultAsync<Result<void, DataError>, DataError> {
    const { key } = tenant

    return writing(
      this.#directory.db
        .query(membershipRemoveStatement, {
          identity: recordId('identity', identity),
          tenant: recordId('tenant', tenant.id),
        })
        .retry(),
      `could not remove the membership of ${identity} in ${key}`,
    )
      .andThen(() =>
        ResultAsync.fromPromise(this.#revoke(identity, tenantRegionId(key)), (cause) =>
          dataError(
            'data:WRITE_FAILED',
            `could not take ${key} from the connections of ${identity}`,
            cause,
          ),
        ),
      )
      .andThen(() =>
        // The delete's outcome is the answer's, once the listeners were told (`tell`).
        ResultAsync.fromSafePromise(Promise.resolve(this.#members.remove(key, identity))),
      )
  }

  /**
   * The listeners of `identity` hear its memberships whatever `outcome` was, and `outcome`
   * answers: the telling never fails.
   */
  tell(identity: IdentityId, outcome: Result<void, DataError>): ResultAsync<void, DataError> {
    return this.#listeners.tell(identity).andThen(() => outcome)
  }
}
