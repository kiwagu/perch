/**
 * What a simulated device holds of the rows, kept in memory across its reconnects as a device's
 * own database keeps it: each row's version and form, from every unit the device applied. A
 * reconnect subscribes with it, so the gateway answers only the difference.
 */

import type { InventoryEntry, RowRemoval, RowUpsert } from '@workspace/replica/rows'

const keyOf = (table: string, id: string): string => `${table}\u0000${id}`

export class RowInventory {
  readonly #rows = new Map<string, InventoryEntry>()

  /** Every row held, in the order it was first taken. */
  entries(): InventoryEntry[] {
    return [...this.#rows.values()]
  }

  /** Takes an applied unit's upserts and removals. */
  apply(upserts: readonly RowUpsert[], removals: readonly RowRemoval[]): void {
    for (const { table, id, version, form } of upserts) {
      this.#rows.set(keyOf(table, id), { table, id, version, form })
    }

    for (const { table, id } of removals) {
      this.#rows.delete(keyOf(table, id))
    }
  }
}
