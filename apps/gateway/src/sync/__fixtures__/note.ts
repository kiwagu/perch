/**
 * The commands a member's device writes notes with, as the modeling stage compiles them (the
 * author as the record reference `member:<identity id>`); a device turns each into a command on
 * the row path with the replica's own builder.
 */

import type { Command } from '@workspace/data'

import createNoteText from './create-note.surql'
import deleteNoteText from './delete-note.surql'
import updateNoteText from './update-note.surql'

export interface NoteInput {
  /** The note's id, `nte_…`. */
  readonly id: string
  /** The identity id of the member who writes it, `idn_…`. */
  readonly author: string
  readonly text: string
}

const id = { name: 'id', type: 'record<note>' } as const

const createNote: Command<NoteInput> = {
  id: 'gateway.fixture.createNote',
  kind: 'command',
  text: createNoteText,
  params: [id, { name: 'author', type: 'record<member>' }, { name: 'text', type: 'string' }],
  tables: ['note'],
  region: 'tenant',
  ops: [
    {
      op: 'create',
      record: 'id',
      fields: { author: { param: 'author' }, text: { param: 'text' } },
    },
  ],
}

const updateNote: Command<{ id: string; text: string }> = {
  id: 'gateway.fixture.updateNote',
  kind: 'command',
  text: updateNoteText,
  params: [id, { name: 'text', type: 'string' }],
  tables: ['note'],
  region: 'tenant',
  ops: [{ op: 'text.update', record: 'id', field: 'text', value: { param: 'text' } }],
}

const deleteNote: Command<{ id: string }> = {
  id: 'gateway.fixture.deleteNote',
  kind: 'command',
  text: deleteNoteText,
  params: [id],
  tables: ['note'],
  region: 'tenant',
  ops: [{ op: 'delete', record: 'id' }],
}

/** Create, rewrite the text of, and delete a note. */
export const noteCommands = { create: createNote, update: updateNote, remove: deleteNote }
