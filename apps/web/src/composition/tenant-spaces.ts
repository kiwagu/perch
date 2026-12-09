/**
 * `TenantSpaces` keeps an identity's organisation databases in step with its memberships, each
 * under the generation of its membership, and knows which one the tenant region's reads and
 * writes go to.
 */

import { ResultAsync } from 'neverthrow'

import { type DataError, dataError, type LocalDb } from '@workspace/data'
import type { IdentityId } from '@workspace/ids'
import type { ReplicaSchema } from '@workspace/replica'
import {
  type Membership,
  type MembershipGeneration,
  sameGeneration,
} from '@workspace/replica/protocol'
import type { RowLocalStore, RowPeers } from '@workspace/replica/rows'
import type { LockManagerLike } from '@workspace/replica/sync'

import type { TenantDatabaseInventory } from './retained-tenant-databases'
import { openTenantSpace, type TenantSpace } from './tenant-region-space'

export interface TenantSpacesOptions {
  readonly identity: IdentityId
  readonly openLocal: (identity: IdentityId, key: string) => ResultAsync<LocalDb, DataError>
  /** Deletes the database of one organisation of the identity while it is not open. */
  readonly deleteLocal: (identity: IdentityId, key: string) => ResultAsync<void, DataError>
  /** The generation each counted database holds, which the opening of one checks and records. */
  readonly inventory: Pick<TenantDatabaseInventory, 'generationOf' | 'record'>
  readonly schema: ReplicaSchema
  /** The browser's Web Locks, which the writes of rows take; none in an insecure page. */
  readonly locks: LockManagerLike | undefined
  /** The peers this tab stamps its writes of rows with. */
  readonly peers: RowPeers
  /** This tab wrote rows. */
  readonly onRowsWritten: () => void
  readonly onError: (error: DataError) => void
}

/** The rows of one open organisation, as the leading tab's row sync takes them. */
export interface RowSpace {
  readonly key: string
  readonly generation: MembershipGeneration
  readonly rows: RowLocalStore
}

/**
 * The databases of the organisations an identity belongs to, one per membership, and the one the
 * tenant region's reads and writes go to: the one selected while its database is open, otherwise
 * the first by key. A database that does not open is reported and left out: its organisation stays
 * a membership, unavailable on this device (not current, not synced), until a change of
 * memberships asks for it again. Its listeners hear when another one becomes current, or none.
 *
 * A database opens only under the generation of its membership: one the inventory counts under
 * another generation holds the rows of a membership that ended, and is deleted first (one that
 * cannot be deleted is reported and stays closed). A change that names an open organisation
 * under another generation replaces its space: the old one is let go like one the identity left,
 * and the new one opens only on the next change, once the caller deleted the old database.
 */
export class TenantSpaces {
  readonly #options: TenantSpacesOptions
  readonly #open: Map<string, TenantSpace>
  /** The generation each open space was opened under, by key. */
  readonly #generations: Map<string, MembershipGeneration>
  readonly #listeners = new Set<() => void>()
  #memberships: readonly Membership[]
  #current: string | undefined

  private constructor(
    options: TenantSpacesOptions,
    memberships: readonly Membership[],
    opened: readonly Opened[],
    current: string | undefined,
  ) {
    this.#options = options
    this.#memberships = memberships
    this.#open = new Map(opened.map(({ space }) => [space.key, space]))
    this.#generations = new Map(opened.map(({ space, generation }) => [space.key, generation]))
    this.#current = current
    this.#keepCurrent()
  }

  /** Opens the database of each membership; one that does not open is reported and left out. */
  static open(
    options: TenantSpacesOptions,
    memberships: readonly Membership[],
    current: string | undefined,
  ): ResultAsync<TenantSpaces, never> {
    const opening = openEach(options, memberships)

    return ResultAsync.fromSafePromise(opening).map(
      (opened) => new TenantSpaces(options, memberships, opened, current),
    )
  }

  memberships(): readonly Membership[] {
    return this.#memberships
  }

  /** The keys of the organisations whose databases are open, in order. */
  keys(): readonly string[] {
    return [...this.#open.keys()].sort()
  }

  spaces(): readonly TenantSpace[] {
    return [...this.#open.values()]
  }

  /** The rows of every open organisation, with the generation it was opened under. */
  rowSpaces(): readonly RowSpace[] {
    return this.spaces().flatMap((space) => {
      const generation = this.#generations.get(space.key)

      return space.rows === undefined || generation === undefined
        ? []
        : [{ key: space.key, generation, rows: space.rows }]
    })
  }

  current(): string | undefined {
    return this.#current
  }

  /** The open database of the organisation `key`, whether or not it is current. */
  space(key: string): TenantSpace | undefined {
    return this.#open.get(key)
  }

  currentSpace(): TenantSpace | undefined {
    return this.#current === undefined ? undefined : this.#open.get(this.#current)
  }

  /** Makes the open organisation `key` current, or none; a key whose database is not open changes nothing. */
  select(key: string | undefined): void {
    if (key === undefined || this.#open.has(key)) {
      const before = this.currentSpace()

      this.#current = key
      this.#tellIfMoved(before)
    }
  }

  /** Hears another organisation become current, or none; told before the database left is deleted. */
  onChange(listener: () => void): () => void {
    this.#listeners.add(listener)

    return () => this.#listeners.delete(listener)
  }

  /**
   * Follows a change of memberships: opens the databases of new organisations (one that does not
   * open is reported and left out, so the next change tries it again) and lets go of those of the
   * organisations the identity left, or whose membership `next` names under another generation,
   * which it answers (`left`): the caller deletes them once nothing syncs them any more. The keys
   * of the replaced ones (`replaced`) do not open now: the next change opens them, after the
   * caller deleted their old databases. `changed` tells whether the set of open databases changed.
   */
  async change(next: readonly Membership[]): Promise<{
    readonly changed: boolean
    readonly left: readonly TenantSpace[]
    readonly replaced: readonly string[]
  }> {
    const before = this.currentSpace()
    const wanted = new Map(next.map((membership) => [membership.tenant.key, membership]))
    const left = this.spaces().filter((tenant) => {
      const membership = wanted.get(tenant.key)
      const generation = this.#generations.get(tenant.key)

      return (
        membership === undefined ||
        generation === undefined ||
        !sameGeneration(generation, membership.generation)
      )
    })
    const replaced = left.map(({ key }) => key).filter((key) => wanted.has(key))
    const coming = next.filter(
      ({ tenant }) => !this.#open.has(tenant.key) && !replaced.includes(tenant.key),
    )

    this.#memberships = next

    for (const tenant of left) {
      this.#open.delete(tenant.key)
    }

    const opened = await openEach(this.#options, coming)

    for (const { space, generation } of opened) {
      this.#open.set(space.key, space)
      this.#generations.set(space.key, generation)
    }

    this.#keepCurrent()
    this.#tellIfMoved(before)

    return { changed: left.length > 0 || opened.length > 0, left, replaced }
  }

  /**
   * Deletes the databases of organisations the identity left, or whose membership was replaced,
   * and answers the keys of those deleted; a failure is reported. A database the inventory counts
   * under another generation than its space's was deleted and opened anew by another tab: this
   * one only closes its own connection to it, and answers nothing for it.
   */
  delete(left: readonly TenantSpace[]): Promise<readonly string[]> {
    const deleting = left.map((tenant) => {
      const own = this.#generations.get(tenant.key)
      const counted = this.#options.inventory.generationOf(tenant.key)

      this.#generations.delete(tenant.key)

      if (own !== undefined && counted !== undefined && !sameGeneration(own, counted)) {
        return tenant.close().then(
          () => [],
          () => [],
        )
      }

      return tenant.destroy().then(
        () => [tenant.key],
        (cause: unknown) => {
          this.#options.onError(
            dataError(
              'data:WRITE_FAILED',
              `could not delete the local data of organisation ${tenant.key}`,
              cause,
            ),
          )

          return []
        },
      )
    })

    return Promise.all(deleting).then((keys: ReadonlyArray<readonly string[]>) => keys.flat())
  }

  #tellIfMoved(before: TenantSpace | undefined): void {
    if (this.currentSpace() !== before) {
      for (const listener of [...this.#listeners]) {
        // A listener that stopped listening while the others were told is not told.
        if (this.#listeners.has(listener)) {
          listener()
        }
      }
    }
  }

  #keepCurrent(): void {
    if (this.#current === undefined || !this.#open.has(this.#current)) {
      this.#current = this.keys()[0]
    }
  }
}

/** A space opened, with the generation of the membership it was opened for. */
interface Opened {
  readonly space: TenantSpace
  readonly generation: MembershipGeneration
}

/**
 * The database of `membership`'s organisation, ready to open under its generation: one the
 * inventory counts under another generation is deleted first, then the inventory records the
 * membership's generation for it.
 */
function underGeneration(
  options: TenantSpacesOptions,
  membership: Membership,
): ResultAsync<void, DataError> {
  const { key } = membership.tenant
  const counted = options.inventory.generationOf(key)
  const wiped =
    counted === undefined || sameGeneration(counted, membership.generation)
      ? ResultAsync.fromSafePromise<void, DataError>(Promise.resolve())
      : options.deleteLocal(options.identity, key)

  return wiped.map(() => options.inventory.record(key, membership.generation))
}

/**
 * Opens the databases of the organisations of `memberships`, each under its membership's
 * generation; one that does not open is reported and left out.
 */
async function openEach(
  options: TenantSpacesOptions,
  memberships: readonly Membership[],
): Promise<readonly Opened[]> {
  const opened = await Promise.all(
    memberships.map((membership) =>
      underGeneration(options, membership)
        .andThen(() =>
          openTenantSpace({
            key: membership.tenant.key,
            identity: options.identity,
            openLocal: () => options.openLocal(options.identity, membership.tenant.key),
            schema: options.schema,
            locks: options.locks,
            peers: options.peers,
            onRowsWritten: options.onRowsWritten,
            onError: options.onError,
          }),
        )
        .match(
          (space): Opened | undefined => ({ space, generation: membership.generation }),
          (error) => {
            options.onError(error)

            return undefined
          },
        ),
    ),
  )

  return opened.filter((each): each is Opened => each !== undefined)
}
