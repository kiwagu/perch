/**
 * A device's local row store whose operations a spec can wait for. The row sync does its local work
 * one task at a time, each task a chain of store operations and promise callbacks, so once no
 * operation runs and the callbacks pending at that moment ran, it waits for a frame, an answer or
 * the spec.
 */

import type { ResultAsync } from 'neverthrow'

import type { DataError } from '@workspace/data'

import type { RowLocalStore } from '../rows/row-local-store.port'

export interface WatchedRowStore {
  /** `inner`, each of its operations watched until it ends. */
  readonly store: RowLocalStore
  /** Resolves once no operation of the store runs and none started since the last one ended. */
  idle(): Promise<void>
}

export function watchedRowStore(inner: RowLocalStore): WatchedRowStore {
  const running = new Set<Promise<void>>()
  const watch = <T>(operation: ResultAsync<T, DataError>): ResultAsync<T, DataError> => {
    const ended: Promise<void> = Promise.resolve(operation).then(() => {
      running.delete(ended)
    })

    running.add(ended)

    return operation
  }

  return {
    store: {
      inventory: () => watch(inner.inventory()),
      applyUnit: (upserts, removals, current) => watch(inner.applyUnit(upserts, removals, current)),
      localWrite: (table, id, prepare) => watch(inner.localWrite(table, id, prepare)),
      outbox: () => watch(inner.outbox()),
      close: (cid) => watch(inner.close(cid)),
      dropRow: (table, id) => watch(inner.dropRow(table, id)),
      downgrade: (table, id) => watch(inner.downgrade(table, id)),
      dropPending: (table, id) => watch(inner.dropPending(table, id)),
      clearRows: () => watch(inner.clearRows()),
    },
    idle: async () => {
      for (;;) {
        // The next task runs only after every promise callback queued before it.
        await new Promise((resolve) => setImmediate(resolve))

        if (running.size === 0) {
          return
        }

        await Promise.all(running)
      }
    },
  }
}
