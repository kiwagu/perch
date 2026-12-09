import { okAsync, type ResultAsync } from 'neverthrow'
import { beforeEach, describe, expect, it } from 'vitest'

import type { BusError } from '@workspace/cqrs'
import type { Command } from '@workspace/data'
import { FakeShapeRunner } from '@workspace/data/testing'
import { replicaSchema } from '@workspace/database/replica-schema'
import { boundIds, identityIdFactory, idSchemas, isBoundId, noteIdFactory } from '@workspace/ids'
import {
  type Ability,
  CONTRACT_ROLES,
  CONTRACT_VALUES,
  defineAbilityFor,
  NO_ABILITY,
} from '@workspace/kernel'

import type { CommandsPort, ExecuteOptions } from '../../../platform/commands.port'
import {
  type OrganisationResult,
  organisationCommands,
  organisationShape,
} from '../presentation/pages/organisation/organisation.model.gen'

import { NotesService, type OrganisationWriter } from './notes.service'

/** Records the commands it is asked to run and runs none. */
class RecordingCommands implements CommandsPort {
  readonly calls: Array<{ readonly id: string; readonly params: unknown }> = []
  /** The options each call carried, in order. */
  readonly options: Array<ExecuteOptions | undefined> = []

  execute<Params>(
    command: Command<Params>,
    params: Params,
    options?: ExecuteOptions,
  ): ResultAsync<void, BusError> {
    this.calls.push({ id: command.id, params })
    this.options.push(options)

    return okAsync(undefined)
  }
}

const ann = identityIdFactory.create()
const bob = identityIdFactory.create()

const annsNote = {
  id: noteIdFactory.create(),
  author: ann,
  text: 'Hello',
  created_at: new Date('2026-10-17T12:00:00Z'),
}
const bobsNote = {
  id: noteIdFactory.create(),
  author: bob,
  text: 'Plans',
  created_at: new Date('2026-10-17T12:05:00Z'),
}

const tree: OrganisationResult = [annsNote, bobsNote]

let runner: FakeShapeRunner
let commands: RecordingCommands
let notes: NotesService
let ability: Ability
/** Who writes in each organisation now, by its key. */
let writers: Map<string, OrganisationWriter>
/** The organisations a write was asked of, each with what admits it. */
let asked: Array<{ readonly key: string; readonly admitted: (() => boolean) | undefined }>

beforeEach(() => {
  runner = new FakeShapeRunner()
  commands = new RecordingCommands()
  ability = defineAbilityFor({ id: ann, role: CONTRACT_ROLES.member }, replicaSchema)
  runner.set(organisationShape, tree)
  writers = new Map([
    ['acme', { identity: ann, generation: { at: '2026-12-09T10:00:00Z', id: 'mbr_ann' } }],
  ])
  asked = []
  notes = new NotesService(
    runner,
    commands,
    { shape: organisationShape, commands: organisationCommands },
    () => ability,
    {
      forTenant: (key, admitted) => {
        asked.push({ key, admitted })

        return commands
      },
    },
    (key) => writers.get(key),
  )
})

describe('NotesService', () => {
  it('reads and watches the notes of the current organisation, with no parameters', async () => {
    const seen: string[][] = []

    runner.set(organisationShape, tree)

    expect((await notes.read())._unsafeUnwrap()).toEqual(tree)

    const stop = notes.watch((notesTree) => seen.push(notesTree.map(({ text }) => text)))

    expect(seen).toEqual([['Hello', 'Plans']])
    expect(runner.lastParams(organisationShape)).toEqual({})

    stop()

    expect(runner.watching(organisationShape)).toBe(0)
  })

  it('adds a note under the id and the seed it is given', async () => {
    const minted = await boundIds.note.stable(ann, 'seeded', '01m9d00000')

    expect((await notes.add({ author: ann, text: 'Seeded', key: 'acme' }, minted)).isOk()).toBe(
      true,
    )
    expect(commands.calls.map(({ params }) => params)).toEqual([
      { id: minted.id, author: ann, text: 'Seeded' },
    ])
    expect(commands.options).toEqual([{ seed: 'seeded' }])
  })

  it('adds a note under a new id bound to the identity that writes it, by the seed its create carries, with its text trimmed', async () => {
    expect((await notes.add({ author: ann, text: '  Hello all  ', key: 'acme' })).isOk()).toBe(true)

    const [call, ...others] = commands.calls
    const { id, params } = call ?? expect.unreachable('a createNote call')
    const { id: noteId, ...rest } = params as { readonly id: string }

    expect(others).toEqual([])
    expect(id).toBe('organisation.organisation.createNote')
    expect(idSchemas.note.schema.safeParse(noteId).success).toBe(true)
    expect(rest).toEqual({ author: ann, text: 'Hello all' })

    const seed = commands.options[0]?.seed ?? expect.unreachable('the seed of the create')

    expect(await isBoundId(noteId, 'nte', ann, seed)).toBe(true)
  })

  it('writes a new note into the organisation it was added in, admitted only while its author holds the membership it was added under', async () => {
    expect((await notes.add({ author: ann, text: 'Plans', key: 'acme' })).isOk()).toBe(true)

    const [write, ...others] = asked
    const admitted = write?.admitted ?? expect.unreachable('what admits the write')

    expect(others).toEqual([])
    expect(write?.key).toBe('acme')
    expect(admitted()).toBe(true)

    // Removed and admitted again: the same organisation, a membership of another generation.
    writers.set('acme', {
      identity: ann,
      generation: { at: '2026-12-09T11:00:00Z', id: 'mbr_ann_again' },
    })

    expect(admitted()).toBe(false)

    writers.delete('acme')

    expect(admitted()).toBe(false)
  })

  it('refuses a blank or too long note before any command runs', async () => {
    expect(
      (await notes.add({ author: ann, text: '   ', key: 'acme' }))._unsafeUnwrapErr().code,
    ).toBe('note:TEXT_REQUIRED')
    expect(
      (
        await notes.add({
          author: ann,
          text: 'x'.repeat(CONTRACT_VALUES['note.text'].maxLength + 1),
          key: 'acme',
        })
      )._unsafeUnwrapErr().code,
    ).toBe('note:TEXT_TOO_LONG')
    expect(commands.calls).toEqual([])
  })

  it('edits the text of a note, trimmed, and refuses a blank one', async () => {
    const { id } = annsNote

    expect((await notes.edit({ id, text: ' Changed ' })).isOk()).toBe(true)
    expect((await notes.edit({ id, text: ' ' }))._unsafeUnwrapErr().code).toBe('note:TEXT_REQUIRED')
    expect(commands.calls).toEqual([
      { id: 'organisation.organisation.updateNote', params: { id, text: 'Changed' } },
    ])
  })

  it('removes a note', async () => {
    const { id } = annsNote

    expect((await notes.remove({ id })).isOk()).toBe(true)
    expect(commands.calls).toEqual([{ id: 'organisation.organisation.deleteNote', params: { id } }])
  })

  it("refuses editing or removing another member's note before any command runs", async () => {
    expect((await notes.edit({ id: bobsNote.id, text: 'mine' }))._unsafeUnwrapErr().code).toBe(
      'note:FORBIDDEN',
    )
    expect((await notes.remove({ id: bobsNote.id }))._unsafeUnwrapErr().code).toBe('note:FORBIDDEN')
    expect(commands.calls).toEqual([])
  })

  it('lets an admin edit and remove any note, and refuses a note that is not there', async () => {
    ability = defineAbilityFor({ id: ann, role: CONTRACT_ROLES.admin }, replicaSchema)

    expect((await notes.edit({ id: bobsNote.id, text: 'edited' })).isOk()).toBe(true)
    expect((await notes.remove({ id: bobsNote.id })).isOk()).toBe(true)
    expect(
      (await notes.edit({ id: noteIdFactory.create(), text: 'x' }))._unsafeUnwrapErr().code,
    ).toBe('note:NOT_FOUND')
  })

  it('refuses adding a note when nothing is allowed', async () => {
    ability = NO_ABILITY

    expect((await notes.add({ author: ann, text: 'x', key: 'acme' }))._unsafeUnwrapErr().code).toBe(
      'note:FORBIDDEN',
    )
    expect(commands.calls).toEqual([])
  })
})
