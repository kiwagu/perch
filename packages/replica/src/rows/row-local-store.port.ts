/**
 * The device's three parts of the rows of one tenant database, behind one port: the view (the
 * table the shapes read, in its usual place), the base (each row as the server confirmed it, in
 * the form the device receives it) and the outbox (the commands not yet answered, in order). Each
 * change to them is one local transaction, under one exclusive lock per database, so a write of
 * any tab and the leader's apply of what the server sent never interleave.
 */

import type { Result, ResultAsync } from 'neverthrow'

import type { DataError } from '@workspace/data'

import type { RowCommand, RowForm, RowRemoval, RowUpsert, RowValue } from './messages'
import type { Stamp } from './stamps'

/** A set of a scalar field, with its stamp. */
export type RowSet = RowCommand['sets'][number]

/** A change of a text field's document: the update and the version it was built on. */
export type RowDocumentChange = RowCommand['documents'][number]

/** A command the device wrote and the server has not answered yet. */
export interface OutboxEntry {
  readonly cid: string
  readonly table: string
  readonly id: string
  readonly op: RowCommand['op']
  /** A create's seed, which bound its id to its creator; kept for its replay. */
  readonly seed?: string
  readonly sets: readonly RowSet[]
  readonly documents: readonly RowDocumentChange[]
}

/** A row as the server confirmed it to this device: in the writer form with its stamps and documents. */
export interface BaseRow {
  readonly table: string
  readonly id: string
  readonly version: number
  readonly form: RowForm
  readonly values: Readonly<Record<string, RowValue>>
  readonly stamps?: Readonly<Record<string, Stamp>>
  readonly documents?: Readonly<Record<string, Uint8Array>>
}

/**
 * A row as the view holds it: the base with the device's pending commands merged in, its version
 * the base's (0 for a create the server has not taken yet); a writer's with its stamps and its
 * documents, a reader's with neither.
 */
export interface ViewRow {
  readonly table: string
  readonly id: string
  readonly version: number
  readonly values: Readonly<Record<string, RowValue>>
  readonly stamps?: Readonly<Record<string, Stamp>>
  readonly documents?: Readonly<Record<string, Uint8Array>>
}

/** What the device holds of one row locally: its base, if the server confirmed it, and its pending commands in order. */
export interface LocalRow {
  readonly base: BaseRow | undefined
  readonly pending: readonly OutboxEntry[]
}

/** One entry of the inventory a device subscribes with: the base's version and form. */
export interface InventoryEntry {
  readonly table: string
  readonly id: string
  readonly version: number
  readonly form: RowForm
}

/** What a local write leaves: the command to send, and the row as the view now shows it (none: deleted). */
export interface PreparedWrite {
  readonly entry: OutboxEntry
  readonly view: ViewRow | null
}

export interface RowLocalStore {
  /**
   * What the base holds, never the view: a pending create is not listed, a pending delete is. A
   * change in flight, of this tab or another, is listed only once it committed.
   */
  inventory(): ResultAsync<readonly InventoryEntry[], DataError>
  /**
   * Applies one unit the server sent, whole: each upsert becomes the row's base and the view is
   * rebuilt from it and the row's pending commands; a plain upsert drops the row's pending
   * commands, as a removal drops the row with them. A row whose view, its pending commands merged
   * on top, the table refuses shows its base alone, its commands kept for the gateway to judge.
   * Answers the pending commands it dropped.
   * `current` is asked once the lock let the unit in, before anything is read, and again right
   * before the commit: a unit of a subscription retired while it waited or read (its sync stopped
   * or replaced) writes nothing and answers no command.
   */
  applyUnit(
    upserts: readonly RowUpsert[],
    removals: readonly RowRemoval[],
    current?: () => boolean,
  ): ResultAsync<readonly OutboxEntry[], DataError>
  /**
   * Reads the row's base and pending commands, runs `prepare` on them and, unless it refuses,
   * writes the view it answers and appends its command, all as one operation no other change of
   * this database comes between.
   */
  localWrite(
    table: string,
    id: string,
    prepare: (local: LocalRow) => Result<PreparedWrite, DataError>,
  ): ResultAsync<OutboxEntry, DataError>
  /** The pending commands, in the order they were written. */
  outbox(): ResultAsync<readonly OutboxEntry[], DataError>
  /** Takes the command `cid` out of the outbox: the server answered it. */
  close(cid: string): ResultAsync<void, DataError>
  /** Drops the row: its view, its base and its pending commands. Answers the pending commands it dropped. */
  dropRow(table: string, id: string): ResultAsync<readonly OutboxEntry[], DataError>
  /**
   * The member may only read the row now: drops its pending commands and erases the stamps and
   * the documents from its view and its base. Answers the pending commands it dropped.
   */
  downgrade(table: string, id: string): ResultAsync<readonly OutboxEntry[], DataError>
  /**
   * The gateway refused the row's command in flight: it goes with every later pending command of
   * the row, which build on it, and the view goes back to the base. Answers the commands it dropped.
   */
  dropPending(table: string, id: string): ResultAsync<readonly OutboxEntry[], DataError>
  /** Clears the view and the base of every row table, keeping the outbox for its replay. */
  clearRows(): ResultAsync<void, DataError>
}
