/**
 * A table delivered by rows for the engine's specs, so that none of them leans on a table of the
 * product: `memo`, in an organisation's tenant database, owned by its author, read by every admin
 * and member, its `body` a mergeable text whose document lives in the row's own `body_doc`, its
 * version and stamps in `row_version` and `row_stamps`. Beside it the schema keeps an identity's
 * private profile and an organisation's settings, the region tables the row path leaves alone.
 */

import { type LoroDoc, LoroMap, LoroText } from 'loro-crdt'

import type { Command } from '@workspace/data'
import { CONTRACT_ROLES } from '@workspace/kernel'

import { recordKey } from '../keys'
import type { ReplicaSchema } from '../schema'

import { organisationSettingsSchema } from './organisation-settings'
import { profileSchema } from './profile'

export const memoSchema: ReplicaSchema = {
  ...profileSchema,
  ...organisationSettingsSchema,
  memo: {
    region: 'tenant',
    fields: {
      author: { kind: 'record', table: 'member', readonly: true },
      body: { kind: 'text' },
      tag: { kind: 'plain' },
      created_at: { kind: 'datetime', readonly: true },
    },
    owner: 'author',
    can: {
      [CONTRACT_ROLES.member]: { create: 'any', update: 'own', delete: 'own' },
      [CONTRACT_ROLES.admin]: { create: 'any', update: 'any', delete: 'any' },
    },
    read: { roles: [CONTRACT_ROLES.admin, CONTRACT_ROLES.member] },
    rows: {
      idPrefix: 'mmo',
      version: 'row_version',
      stamps: 'row_stamps',
      documents: { body: 'body_doc' },
    },
  },
}

/**
 * Writes a memo into a region document as a region write path would, in one commit; answers with
 * the update. A table delivered by rows has no place in a region, so a batch of it is refused.
 */
export function memoInRegion(
  doc: LoroDoc,
  memo: { readonly id: string; readonly author: string; readonly body: string },
): Uint8Array {
  const from = doc.version()
  const record = doc.getMap('records').setContainer(recordKey('memo', memo.id), new LoroMap())

  record.set('author', `member:${memo.author}`)
  record.setContainer('body', new LoroText()).insert(0, memo.body)
  doc.commit()

  return doc.export({ mode: 'update', from })
}

/** Deletes a memo from a region document in one commit; answers with the update. */
export function memoGoneFromRegion(doc: LoroDoc, id: string): Uint8Array {
  const from = doc.version()

  doc.getMap('records').delete(recordKey('memo', id))
  doc.commit()

  return doc.export({ mode: 'update', from })
}

const memoParam = { name: 'id', type: 'record<memo>' }

/** A command of the fixture over one memo, `$id`, as the modeling stage compiles one. */
function memoCommand<Params>(
  id: string,
  params: Command<Params>['params'],
  ops: Command<Params>['ops'],
): Command<Params> {
  return { id, kind: 'command', text: `-- ${id}`, params, tables: ['memo'], region: 'tenant', ops }
}

/** The fixture's commands over memos: create, set and clear the tag, update the body, delete. */
export const memoCommands = {
  create: memoCommand<{ id: string; author: string; body: string }>(
    'createMemo',
    [memoParam, { name: 'author', type: 'record<member>' }, { name: 'body', type: 'string' }],
    [
      {
        op: 'create',
        record: 'id',
        fields: { author: { param: 'author' }, body: { param: 'body' } },
      },
    ],
  ),
  setTag: memoCommand<{ id: string; tag: string }>(
    'setMemoTag',
    [memoParam, { name: 'tag', type: 'string' }],
    [{ op: 'set', record: 'id', field: 'tag', value: { param: 'tag' } }],
  ),
  clearTag: memoCommand<{ id: string }>(
    'clearMemoTag',
    [memoParam],
    [{ op: 'unset', record: 'id', field: 'tag' }],
  ),
  updateBody: memoCommand<{ id: string; body: string }>(
    'updateMemoBody',
    [memoParam, { name: 'body', type: 'string' }],
    [{ op: 'text.update', record: 'id', field: 'body', value: { param: 'body' } }],
  ),
  remove: memoCommand<{ id: string }>('deleteMemo', [memoParam], [{ op: 'delete', record: 'id' }]),
  /** A command over two memos at once, which the row path refuses. */
  tagTwo: memoCommand<{ id: string; other: string; tag: string }>(
    'tagTwoMemos',
    [memoParam, { name: 'other', type: 'record<memo>' }, { name: 'tag', type: 'string' }],
    [
      { op: 'set', record: 'id', field: 'tag', value: { param: 'tag' } },
      { op: 'set', record: 'other', field: 'tag', value: { param: 'tag' } },
    ],
  ),
}
