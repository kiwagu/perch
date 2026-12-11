import type { ResultAsync } from 'neverthrow'

import type { DataError } from '@workspace/data'
import type { LinkCheck, LinkState } from '@workspace/notifications'

/** Where a queued link mail reads its link as it is now, by the link's check. */
export interface LinkStates {
  read(check: LinkCheck): ResultAsync<LinkState, DataError>
}
