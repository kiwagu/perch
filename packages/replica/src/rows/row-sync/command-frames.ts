import type { MembershipGeneration } from '../../protocol'
import { encodedSize, splitParts } from '../fragments'
import { encodeRowMessage, type RowClientMessage, rowClientMessage } from '../messages'
import type { OutboxEntry } from '../row-local-store.port'

/**
 * The frames that carry `entry` as a command of the subscription `envelope` names: the command
 * itself, or its parts when it is larger than `frameBytes`.
 */
export function commandFrames(
  envelope: {
    readonly region: string
    readonly generation: MembershipGeneration
    readonly sub: string
  },
  entry: OutboxEntry,
  frameBytes: number,
): RowClientMessage[] {
  const message: RowClientMessage = {
    type: 'row-command',
    ...envelope,
    cid: entry.cid,
    table: entry.table,
    op: entry.op,
    id: entry.id,
    ...(entry.seed === undefined ? {} : { seed: entry.seed }),
    sets: [...entry.sets],
    documents: [...entry.documents],
  }
  const text = encodeRowMessage(rowClientMessage, message)

  return encodedSize(text) <= frameBytes
    ? [message]
    : splitParts(
        new TextEncoder().encode(text),
        { ...envelope, unit: crypto.randomUUID() },
        frameBytes,
      )
}
