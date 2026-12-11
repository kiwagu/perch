/**
 * What a device's row sync of one organisation is given, and what it offers the leading tab that
 * runs it.
 */

import type { ResultAsync } from 'neverthrow'

import type { DataError } from '@workspace/data'

import type { MembershipGeneration } from '../../protocol'
import type { RowRefusalReason } from '../messages'
import type { OutboxEntry, RowLocalStore } from '../row-local-store.port'
import type { RowChannel } from '../row-transport.port'

/** Commands the device dropped: refused by the gateway, or overtaken by what the gateway sent. */
export interface RowSyncRefusal {
  readonly reason: RowRefusalReason | 'dropped'
  readonly entries: readonly OutboxEntry[]
}

export interface RowSyncOptions {
  readonly region: string
  readonly generation: MembershipGeneration
  readonly local: RowLocalStore
  readonly transport: RowChannel
  /** Commands the user wrote were dropped: the user is told, once per drop. */
  readonly onRefused: (refusal: RowSyncRefusal) => void
  /** The rows or the outbox changed. */
  readonly onChanged: () => void
  /** The most bytes of one frame; `ROW_FRAME_BYTES` unless a spec needs small frames. */
  readonly frameBytes?: number
  /** The most bytes of a subscribe; `ROW_INVENTORY_LIMIT_BYTES` unless a spec needs a small limit. */
  readonly inventoryLimitBytes?: number
}

export interface RowSync {
  start(): void
  stop(): void
  /** The outbox has more to send: it goes once the subscription is complete. */
  drain(): void
  /** Resolves true once the subscription is complete and nothing is unsent, false at the timeout. */
  settled(timeoutMs: number): Promise<boolean>
  /** How many commands wait in the outbox. */
  unsent(): ResultAsync<number, DataError>
}
