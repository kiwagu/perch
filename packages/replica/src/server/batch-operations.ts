/**
 * What a pushed batch writes, read from the document it makes and from its own operations: the
 * records it changed, the records its operations name (one it added and deleted again included),
 * and a root other than the records map it wrote into. The validator judges the batch on these.
 */

import type { Frontiers, LoroDoc, VersionVector } from 'loro-crdt'
import { err, ok, Result } from 'neverthrow'

import type { RejectReason } from '../protocol'

/** Why the server refuses a pushed batch, with the record or the cause it refuses. */
export interface BatchRejection {
  readonly reason: RejectReason
  readonly detail: string
}

export const RECORDS = 'records'

/** The prefix of the name Loro gives a mergeable container (a record's text), a root in the operations. */
export const MERGEABLE_ROOT = 'cid:root-🤝:'

export function writesOutside(container: string): BatchRejection {
  return { reason: 'malformed', detail: `writes outside ${RECORDS}: ${container}` }
}

/** Runs a Loro call on what the batch brought: one that throws on crafted bytes refuses the batch. */
export function fromLoro<T>(call: () => T): Result<T, BatchRejection> {
  return Result.fromThrowable(
    call,
    (cause): BatchRejection => ({ reason: 'malformed', detail: String(cause) }),
  )()
}

/**
 * The keys of records the batch's own operations set or deleted in the records map since
 * `from`, a record the batch adds and deletes again included: what the batch leaves behind may
 * show none of them, while the region would still store and send all of its history. A record of
 * a table delivered by rows has no place in that history; any other record undone within the
 * batch stays accepted, as a device's refused batch sent again with its inverse must be.
 */
export function recordKeysNamed(
  doc: LoroDoc,
  from: VersionVector,
): Result<Set<string>, BatchRejection> {
  const records = doc.getMap(RECORDS).id
  const exported = fromLoro(() => doc.exportJsonUpdates(from, doc.oplogVersion(), false))

  if (exported.isErr()) {
    return err(exported.error)
  }

  const keys = new Set<string>()

  for (const change of exported.value.changes) {
    for (const operation of change.ops) {
      if (operation.container === records && 'key' in operation.content) {
        keys.add(operation.content.key)
      }
    }
  }

  return ok(keys)
}

/**
 * The keys of the records a document changed between two versions: the keys the `records`
 * map itself changed, and the record that holds each changed container nested inside one.
 * A change to any other root container is refused: nothing projects it, so it would only
 * be stored and replicated. A root is a name and a type, while a path names only the root,
 * so a root of another type under the name `records` is told apart by its container id.
 */
export function touchedRecordKeys(
  doc: LoroDoc,
  from: Frontiers,
  to: Frontiers,
): Result<Set<string>, BatchRejection> {
  const records = doc.getMap(RECORDS).id
  const touched = new Set<string>()
  const diffs = fromLoro(() => doc.diff(from, to, false))

  if (diffs.isErr()) {
    return err(diffs.error)
  }

  for (const [container, diff] of diffs.value) {
    const found = fromLoro(() => doc.getPathToContainer(container))

    if (found.isErr()) {
      return err(found.error)
    }

    const path = found.value

    if (!path) {
      continue
    }

    if (path[0] !== RECORDS) {
      return err(writesOutside(String(path[0])))
    }

    // No root other than the records map was ever accepted, so a write into one changes the root itself.
    if (path.length === 1 && container !== records) {
      return err(writesOutside(container))
    }

    if (path.length > 1) {
      touched.add(String(path[1]))
    } else if (diff.type === 'map') {
      for (const key of Object.keys(diff.updated)) {
        touched.add(key)
      }
    }
  }

  return ok(touched)
}

/**
 * A root container other than the records map that an operation of the batch wrote, read from
 * the operations themselves: a write a later operation of the same batch undid is refused too,
 * because the operations would still be stored and replicated. The mergeable containers of a
 * record's fields are roots in the operations, and they are not foreign: one is told apart by
 * its name and by the path to it, and accepted when the path leads into the records or when it
 * has no path (its record is gone, or the field it belongs to is not set).
 */
export function foreignRoot(
  doc: LoroDoc,
  fork: LoroDoc,
): Result<string | undefined, BatchRejection> {
  const records = fork.getMap(RECORDS).id
  const changes = fromLoro(() => fork.exportJsonUpdates(doc.version(), fork.version()).changes)

  if (changes.isErr()) {
    return err(changes.error)
  }

  for (const change of changes.value) {
    for (const op of change.ops) {
      if (!op.container.startsWith('cid:root-') || op.container === records) {
        continue
      }

      if (!op.container.startsWith(MERGEABLE_ROOT)) {
        return ok(op.container)
      }

      const path = fromLoro(() => fork.getPathToContainer(op.container))

      if (path.isErr()) {
        return err(path.error)
      }

      if (path.value !== undefined && path.value[0] !== RECORDS) {
        return ok(op.container)
      }
    }
  }

  return ok(undefined)
}
