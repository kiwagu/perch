import type { RowForm } from '../../rows'

/** What a subscription holds of a row, or may hold: its version and its form. */
export interface HeldRow {
  readonly version: number
  readonly form: RowForm
}

/**
 * What a device holding `held` lacks against `visible`, the rows it may hold now: the rows it
 * holds as they are (`unchanged`), the rows it holds in another form than it may now
 * (`formChanges`), the rows it lacks or holds at another version (`upserts`), and the rows it
 * holds and may no longer (`removals`). Keys keep the order they come in.
 */
export function visibleDiff(
  held: ReadonlyMap<string, HeldRow>,
  visible: ReadonlyMap<string, HeldRow>,
): {
  readonly unchanged: readonly string[]
  readonly formChanges: readonly string[]
  readonly upserts: readonly string[]
  readonly removals: readonly string[]
} {
  const unchanged: string[] = []
  const formChanges: string[] = []
  const upserts: string[] = []

  for (const [key, now] of visible) {
    const before = held.get(key)

    if (before === undefined) {
      upserts.push(key)
    } else if (before.form !== now.form) {
      formChanges.push(key)
    } else if (before.version !== now.version) {
      upserts.push(key)
    } else {
      unchanged.push(key)
    }
  }

  const removals = [...held.keys()].filter((key) => !visible.has(key))

  return { unchanged, formChanges, upserts, removals }
}
