/**
 * The write path of a tenant's tables delivered by rows, in any tab, the leader's or a
 * follower's: a command becomes a row command (`toRowCommand`), and its view row and its outbox
 * entry are written in one local transaction under the database's rows lock. The leader's row
 * sync sends the outbox; nothing here reaches the network.
 */

import { LoroDoc } from 'loro-crdt'
import { errAsync, type ResultAsync } from 'neverthrow'

import type { Command, CommandMeta, DataError, WritePathPort } from '@workspace/data'

import type { ReplicaSchema } from '../schema'

import { type RowPeers, rowTargetOf, toRowCommand } from './command-of'
import type { RowLocalStore } from './row-local-store.port'
import { mergeView } from './view-merge'

export interface RowWritePathOptions {
  readonly store: RowLocalStore
  readonly schema: ReplicaSchema
  readonly peers: RowPeers
  readonly now?: () => Date
}

export class RowWritePath implements WritePathPort {
  readonly #options: RowWritePathOptions

  constructor(options: RowWritePathOptions) {
    this.#options = options
  }

  run<Params>(
    command: Command<Params>,
    params: Params,
    meta: CommandMeta = {},
  ): ResultAsync<void, DataError> {
    const { store, schema, peers, now } = this.#options
    const target = rowTargetOf(command, params, schema)

    if (target.isErr()) {
      return errAsync(target.error)
    }

    const { table, id } = target.value

    return store
      .localWrite(table, id, (local) =>
        toRowCommand({
          command,
          params,
          meta,
          schema,
          local,
          peers,
          ...(now === undefined ? {} : { now }),
        }).map((entry) => ({
          entry,
          view:
            entry.op === 'delete'
              ? null
              : mergeView(table, id, local.base, [...local.pending, entry]),
        })),
      )
      .map(() => undefined)
  }
}

/** A peer Loro would pick at random. */
const randomPeer = (): string => new LoroDoc().peerIdStr

/**
 * The peers of one tab: a fresh random one for its stamps, and one per document it writes, picked
 * at random the first time this tab writes that document, so two tabs, and one tab before and
 * after a restart, never write a document under one peer.
 */
export function tabPeers(): RowPeers {
  const documents = new Map<string, string>()

  return {
    stamp: randomPeer(),
    documentOf: (table, id, field) => {
      const key = `${table}:${id}:${field}`
      const known = documents.get(key) ?? randomPeer()

      documents.set(key, known)

      return known
    },
  }
}
