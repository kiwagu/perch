import type { RegionDoc } from '@workspace/replica'
import type { BaseRow, RowPeers } from '@workspace/replica/rows'

import type { SmokeDevice, SmokeRowSubscription } from '../device'
import type { SignedIn } from '../http'

/**
 * A member of the organisation as the smoke drives it: who signed in, its device, its copy of
 * the organisation's region (its settings), its subscription to the organisation's rows (its
 * notes), the peers it writes rows under, and the rows it holds, by id, as the gateway last
 * sent them.
 */
export interface Member {
  readonly signedIn: SignedIn
  readonly device: SmokeDevice
  readonly doc: RegionDoc
  readonly rows: SmokeRowSubscription
  readonly peers: RowPeers
  readonly held: Map<string, BaseRow>
}
