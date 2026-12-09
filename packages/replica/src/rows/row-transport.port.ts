import type { SyncTransport } from '../sync'

import type { RowClientMessage, RowServerMessage } from './messages'

/**
 * The row path's side of the device's channel to the gateway: the same socket as the region path,
 * its messages in their own unions.
 */
export interface RowTransport {
  /** Sends when the channel is up and the gateway has welcomed the device; false otherwise. */
  sendRow(message: RowClientMessage): boolean
  onRowMessage(listener: (message: RowServerMessage) => void): () => void
}

/** What a row sync uses of the channel: the row messages, its ups and downs, and a reconnect. */
export type RowChannel = RowTransport & Pick<SyncTransport, 'onChannel' | 'reconnect'>
