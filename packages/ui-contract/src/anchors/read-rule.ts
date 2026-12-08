/**
 * The read rule of an entity delivered by rows (`x-perch.read`): the roles of the organisation
 * whose members read every entry, and the field whose value `organisation` lets every member read
 * the entry. The owner reads and manages its own entries and is never listed. Browser-safe: the
 * settled-state check derives what a reader may see from it.
 */

/** Who reads the entries of an entity delivered by rows, besides their owner. */
export interface EntityReadRule {
  readonly roles: readonly string[]
  readonly visibleBy?: string
}

/** The values of a visibility field: private to its owner (and the read roles), or the organisation's. */
export const VISIBILITY_FIELD_VALUES = ['private', 'organisation'] as const

/** The value a new entry's visibility field takes when its create sets none. */
export const VISIBILITY_DEFAULT = 'private'
