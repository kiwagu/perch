/**
 * What a change of memberships does to the row hub, inside the organisation's turn it holds: it
 * fences the member's row subscriptions there before it writes, so nothing more is sent them,
 * then brings them to what the directory committed (closed when the membership ended, the rest of
 * the organisation's subscriptions given their losses first), whatever its writes answered, as a
 * write that failed partway leaves the directory as it left it. The hub recovers a read of its
 * own that failed there, so the change answers what its writes answered. An organisation that
 * goes whole has its row subscriptions retired. None of these asks for a turn: the change already
 * holds it.
 */

import { type Result, ResultAsync } from 'neverthrow'

import { tenantRegionId } from '@workspace/data'
import type { IdentityId } from '@workspace/ids'
import type { RowHub, TenantTurn } from '@workspace/replica/server'

/** The row hub's steps a change of memberships takes in a turn it holds. */
export type MembershipRowHub = Pick<RowHub, 'fenceMember' | 'reconcileMember' | 'retireTenant'>

/** The organisation a change is made in: its id and its key. */
export interface ChangedTenant {
  readonly id: string
  readonly key: string
}

export class MembershipRows {
  readonly #hub: MembershipRowHub
  readonly #reads: (tenantId: string) => TenantTurn

  /** `reads`: what the directory holds of an organisation's memberships, read in its turn. */
  constructor(hub: MembershipRowHub, reads: (tenantId: string) => TenantTurn) {
    this.#hub = hub
    this.#reads = reads
  }

  /**
   * Fences the row subscriptions of `identity` to `tenant`, runs `writes`, then reconciles them,
   * whatever the writes answered. Answers what the writes answered.
   */
  around<T, E>(
    tenant: ChangedTenant,
    identity: IdentityId,
    writes: () => ResultAsync<T, E>,
  ): ResultAsync<T, E> {
    const region = tenantRegionId(tenant.key)
    const run = async (): Promise<Result<T, E>> => {
      this.#hub.fenceMember(region, identity)

      const written = await writes()

      await this.#hub.reconcileMember(this.#reads(tenant.id), region, identity)

      return written
    }

    return new ResultAsync(run())
  }

  /** The organisation with `key` is gone: its row subscriptions stop and go, without a frame. */
  retire(key: string): void {
    this.#hub.retireTenant(tenantRegionId(key))
  }
}
