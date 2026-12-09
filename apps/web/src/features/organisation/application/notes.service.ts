import { err, errAsync, ok, okAsync, type Result, ResultAsync } from 'neverthrow'

import type { BusError } from '@workspace/cqrs'
import type { Command, DataError, Shape, ShapeRunnerPort } from '@workspace/data'
import { token } from '@workspace/di'
import { boundIds, type IdentityId, type NoteId } from '@workspace/ids'
import type { Ability } from '@workspace/kernel'

import type { CommandsPort } from '../../../platform/commands.port'
import type { TenantCommandsPort } from '../../../platform/tenant-commands.port'
import { checkNoteText } from '../domain/note.entity'

/**
 * One note of the organisation page: what the page shows and edits. A type rather than an
 * interface, so a row is a record an ability can judge as it is.
 */
export type NoteRow = {
  readonly id: NoteId
  /** The member who wrote it, by the key of the identity. */
  readonly author: string
  readonly text: string
  readonly created_at: Date
}

/** The reads and writes the service needs; the module passes the ones the modeling stage generated. */
export interface NotesModel {
  readonly shape: Shape<Record<string, never>, readonly NoteRow[]>
  readonly commands: {
    readonly createNote: Command<{
      readonly id: NoteId
      readonly author: string
      readonly text: string
    }>
    readonly updateNote: Command<{ readonly id: NoteId; readonly text: string }>
    readonly deleteNote: Command<{ readonly id: NoteId }>
  }
}

/** A note's text as the domain accepts it, or the rule it breaks. */
function noteText(text: string): Result<string, BusError> {
  return checkNoteText(text).mapErr((violations) => ({
    code: violations[0]?.code ?? 'note:INVALID_TEXT',
    causes: violations,
  }))
}

const forbidden: BusError = {
  code: 'note:FORBIDDEN',
  message: 'the rules of the organisation do not allow this change',
}

/**
 * Reads and writes the notes of the current organisation: the runner and the write path send
 * them to its tenant region, and follow the organisation that becomes current. A new note goes
 * to the organisation it was added in, never to another that became current meanwhile, and only
 * while the account is still its member.
 */
export class NotesService {
  constructor(
    private readonly runner: ShapeRunnerPort,
    private readonly commands: CommandsPort,
    private readonly model: NotesModel,
    /** What the signed-in member may do in the current organisation, asked at each change. */
    private readonly ability: () => Ability,
    private readonly tenants: TenantCommandsPort,
    /** Whether the account is a member of the organisation `key` now. */
    private readonly memberOf: (key: string) => boolean,
  ) {}

  read(): ResultAsync<readonly NoteRow[], DataError> {
    return this.runner.read(this.model.shape, {})
  }

  watch(onTree: (tree: readonly NoteRow[]) => void): () => void {
    return this.runner.watch(this.model.shape, {}, onTree)
  }

  /**
   * Adds a note by `input.author`, the signed-in identity, to the organisation `input.key`, the
   * current one when it was added, under a fresh id bound to the author, or under `minted`, an id
   * and the seed it was minted from with the author (a stable id the seed gives each run).
   */
  add(
    input: { readonly author: IdentityId; readonly text: string; readonly key: string },
    minted?: { readonly id: NoteId; readonly seed: string },
  ): ResultAsync<void, BusError> {
    const allowed: Result<string, BusError> = this.ability().can('create', 'note')
      ? ok(input.text)
      : err(forbidden)

    // The id is bound to its author by a seed the create carries, which the gateway checks.
    return allowed
      .andThen(noteText)
      .asyncAndThen((text) =>
        ResultAsync.fromSafePromise(
          minted === undefined ? boundIds.note.allocate(input.author) : Promise.resolve(minted),
        ).andThen(({ id, seed }) =>
          this.tenants
            .forTenant(input.key, () => this.memberOf(input.key))
            .execute(this.model.commands.createNote, { id, author: input.author, text }, { seed }),
        ),
      )
  }

  edit(input: { readonly id: NoteId; readonly text: string }): ResultAsync<void, BusError> {
    return noteText(input.text).asyncAndThen((text) =>
      this.#noteOf(input.id)
        .andThen((row) => this.#allowed('update', row))
        .andThen(() =>
          this.commands.execute(this.model.commands.updateNote, { id: input.id, text }),
        ),
    )
  }

  remove(input: { readonly id: NoteId }): ResultAsync<void, BusError> {
    return this.#noteOf(input.id)
      .andThen((row) => this.#allowed('delete', row))
      .andThen(() => this.commands.execute(this.model.commands.deleteNote, { id: input.id }))
  }

  /** The note `id` as this device holds it, or `note:NOT_FOUND`. */
  #noteOf(id: NoteId): ResultAsync<NoteRow, BusError> {
    return this.read()
      .mapErr((error): BusError => ({ code: error.code, message: error.message }))
      .andThen((rows) => {
        const row = rows.find((note) => note.id === id)

        return row
          ? okAsync(row)
          : errAsync<NoteRow, BusError>({
              code: 'note:NOT_FOUND',
              message: `no note ${id} on this device`,
            })
      })
  }

  #allowed(action: 'update' | 'delete', row: NoteRow): Result<NoteRow, BusError> {
    return this.ability().can(action, 'note', row) ? ok(row) : err(forbidden)
  }
}

export const NOTES_SERVICE = token<NotesService>('NotesService')
