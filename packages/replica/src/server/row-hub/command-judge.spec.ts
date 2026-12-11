import { LoroDoc } from 'loro-crdt'
import { describe, expect, it } from 'vitest'

import { CONTRACT_ROLES, defineAbilityFor, type Member } from '@workspace/kernel'

import { memoSchema } from '../../__fixtures__/row-memo'
import type { RowCommand, Stamp } from '../../rows'
import { SERVER_PEER } from '../server-peer'

import { type JudgeInput, judgeCommand } from './command-judge'
import type { StoredRow } from './row-store.port'

const ann: Member = { id: 'idn_ann', role: CONTRACT_ROLES.member }
const bob: Member = { id: 'idn_bob', role: CONTRACT_ROLES.member }
const ada: Member = { id: 'idn_ada', role: CONTRACT_ROLES.admin }

/** A body document written by `peer`, as its snapshot. */
function bodyDocument(text: string, peer: number): Uint8Array<ArrayBuffer> {
  const doc = new LoroDoc()

  doc.setPeerId(peer)
  doc.getText('text').insert(0, text)
  doc.commit()

  return Uint8Array.from(doc.export({ mode: 'snapshot' }))
}

/**
 * An edit of the body document `snapshot` (none: a new document) by `peer`: its update and the
 * version it was built on.
 */
function bodyEdit(snapshot: Uint8Array, peer: number, edit: (doc: LoroDoc) => void) {
  const doc = snapshot.length === 0 ? new LoroDoc() : LoroDoc.fromSnapshot(snapshot)
  const base = doc.version()

  doc.setPeerId(peer)
  edit(doc)
  doc.commit()

  return {
    field: 'body',
    update: Uint8Array.from(doc.export({ mode: 'update', from: base })),
    base: Uint8Array.from(base.encode()),
  }
}

const stamp = (counter: number, peer = '7'): Stamp => ({ counter, peer })

/** Ann's memo as the server stores it. */
const stored: StoredRow = {
  table: 'memo',
  id: 'mmo_a',
  version: 3,
  values: { author: 'member:idn_ann', body: 'hello', tag: 'draft' },
  stamps: { author: stamp(1), tag: stamp(2) },
  documents: { body: bodyDocument('hello', 7) },
}

function command(over: Partial<RowCommand> = {}): RowCommand {
  return {
    type: 'row-command',
    region: 'tenant:acme',
    generation: { at: '2026-12-09T10:00:00Z', id: 'mbr_ann' },
    sub: 'sub-1',
    cid: 'cmd-1',
    table: 'memo',
    op: 'update',
    id: 'mmo_a',
    sets: [],
    documents: [],
    ...over,
  }
}

function judge(over: Partial<JudgeInput> & { readonly command: RowCommand }) {
  const member = over.member ?? ann

  return judgeCommand({
    member,
    ability: defineAbilityFor(member, memoSchema),
    schema: memoSchema,
    stored,
    tombstoned: false,
    readable: true,
    ...over,
  })
}

const refusalOf = (result: ReturnType<typeof judge>) => (result.isErr() ? result.error : 'judged')

describe('judgeCommand, the target', () => {
  it('answers unknown-row for an update or a delete of an absent, tombstoned or unreadable row, before any payload check', () => {
    const invalid = command({ sets: [{ field: 'row_version', value: 9, stamp: stamp(9) }] })

    expect(refusalOf(judge({ command: invalid, stored: undefined }))).toBe('unknown-row')
    expect(refusalOf(judge({ command: invalid, stored: undefined, tombstoned: true }))).toBe(
      'unknown-row',
    )
    expect(refusalOf(judge({ command: invalid, readable: false }))).toBe('unknown-row')
    expect(refusalOf(judge({ command: command({ op: 'delete' }), stored: undefined }))).toBe(
      'unknown-row',
    )
  })

  it('answers unknown-row for a create on a tombstoned id', () => {
    const create = command({
      op: 'create',
      seed: 'seed-1',
      sets: [{ field: 'author', value: 'member:idn_ann', stamp: stamp(1) }],
    })

    expect(refusalOf(judge({ command: create, stored: undefined, tombstoned: true }))).toBe(
      'unknown-row',
    )
  })

  it("judges a create on its creator's existing id as an update: its equal sets change nothing", () => {
    const replay = command({
      op: 'create',
      seed: 'seed-1',
      sets: [{ field: 'author', value: 'member:idn_ann', stamp: stamp(1) }],
      documents: [],
    })

    expect(judge({ command: replay })._unsafeUnwrap()).toEqual({ kind: 'no-change' })
  })
})

describe('judgeCommand, the peers', () => {
  it("refuses a set stamped with the server's peer, before the sets are judged", () => {
    const sets = [
      { field: 'tag', value: 'x', stamp: stamp(5, SERVER_PEER) },
      { field: 'nope', value: 1, stamp: stamp(5) },
    ]

    expect(refusalOf(judge({ command: command({ sets }) }))).toBe('forbidden')
  })

  it("refuses a document operation of the server's peer", () => {
    const documents = [
      bodyEdit(stored.documents['body'] ?? new Uint8Array(), 1, (doc) =>
        doc.getText('text').insert(5, '!'),
      ),
    ]
    const serverPeer = new LoroDoc()

    serverPeer.import(stored.documents['body'] ?? new Uint8Array())
    const base = serverPeer.version()

    serverPeer.setPeerId(SERVER_PEER)
    serverPeer.getText('text').insert(0, '>')
    serverPeer.commit()

    expect(refusalOf(judge({ command: command({ documents }) }))).toBe('judged')
    expect(
      refusalOf(
        judge({
          command: command({
            documents: [
              {
                field: 'body',
                update: Uint8Array.from(serverPeer.export({ mode: 'update', from: base })),
                base: Uint8Array.from(base.encode()),
              },
            ],
          }),
        }),
      ),
    ).toBe('forbidden')
  })
})

describe('judgeCommand, the sets', () => {
  it('takes a set whose stamp is not greater than the stored one as a no-op', () => {
    const sets = [
      { field: 'tag', value: 'older', stamp: stamp(1, '9') },
      { field: 'tag', value: 'replayed', stamp: stamp(2) },
    ]

    expect(judge({ command: command({ sets: [sets[0]!] }) })._unsafeUnwrap()).toEqual({
      kind: 'no-change',
    })
    expect(judge({ command: command({ sets: [sets[1]!] }) })._unsafeUnwrap()).toEqual({
      kind: 'no-change',
    })
  })

  it('refuses a set of a field outside the table, of a mechanism column or of a text field as invalid', () => {
    for (const field of ['nope', 'row_version', 'row_stamps', 'body_doc', 'body', 'constructor']) {
      expect(
        refusalOf(judge({ command: command({ sets: [{ field, value: 'x', stamp: stamp(9) }] }) })),
      ).toBe('invalid')
    }
  })

  it('refuses a newer set of a readonly field or of the owner after the create as readonly-field', () => {
    expect(
      refusalOf(
        judge({
          command: command({
            sets: [{ field: 'created_at', value: '2026-01-01T00:00:00Z', stamp: stamp(9) }],
          }),
        }),
      ),
    ).toBe('readonly-field')
    expect(
      refusalOf(
        judge({
          command: command({
            sets: [{ field: 'author', value: 'member:idn_ann', stamp: stamp(9) }],
          }),
        }),
      ),
    ).toBe('readonly-field')
  })

  it('refuses a create whose owner is not the actor as foreign-owner', () => {
    const create = command({
      op: 'create',
      seed: 'seed-1',
      sets: [{ field: 'author', value: 'member:idn_bob', stamp: stamp(1) }],
      documents: [
        { ...bodyEdit(new Uint8Array(), 7, (doc) => doc.getText('text').insert(0, 'hi')) },
      ],
    })

    expect(refusalOf(judge({ command: create, stored: undefined }))).toBe('foreign-owner')
  })

  it('writes the newer sets with their stamps, the row keeping its other stamps', () => {
    const judged = judge({
      command: command({ sets: [{ field: 'tag', value: 'final', stamp: stamp(3) }] }),
    })._unsafeUnwrap()

    expect(judged).toMatchObject({
      kind: 'write',
      write: {
        table: 'memo',
        id: 'mmo_a',
        identity: 'idn_ann',
        create: false,
        values: { tag: 'final' },
        stamps: { author: stamp(1), tag: stamp(3) },
        documents: {},
        peers: ['7'],
      },
    })
  })
})

describe('judgeCommand, the documents', () => {
  const snapshot = stored.documents['body'] ?? new Uint8Array()

  it('refuses an update whose dependencies the stored document lacks as invalid', () => {
    const ahead = LoroDoc.fromSnapshot(snapshot)

    ahead.setPeerId(9)
    ahead.getText('text').insert(5, ' there')
    ahead.commit()

    const later = bodyEdit(ahead.export({ mode: 'snapshot' }), 9, (doc) =>
      doc.getText('text').insert(0, '>'),
    )

    expect(refusalOf(judge({ command: command({ documents: [later] }) }))).toBe('invalid')
  })

  it("refuses an update that reaches beyond the field's text as invalid", () => {
    const beyond = bodyEdit(snapshot, 9, (doc) => doc.getMap('other').set('k', 1))

    expect(refusalOf(judge({ command: command({ documents: [beyond] }) }))).toBe('invalid')
  })

  it('refuses a document of a field that has none, or bytes that are no update, as invalid', () => {
    const edit = bodyEdit(snapshot, 9, (doc) => doc.getText('text').insert(0, '>'))

    expect(refusalOf(judge({ command: command({ documents: [{ ...edit, field: 'tag' }] }) }))).toBe(
      'invalid',
    )
    expect(
      refusalOf(
        judge({
          command: command({ documents: [{ ...edit, update: new Uint8Array([1, 2, 3]) }] }),
        }),
      ),
    ).toBe('invalid')
  })

  it('writes an update that adds operations though the text reads the same, and a later edit depending on it merges', () => {
    const neutral = bodyEdit(snapshot, 9, (doc) => {
      doc.getText('text').insert(5, '!')
      doc.getText('text').delete(5, 1)
    })
    const judged = judge({ command: command({ documents: [neutral] }) })._unsafeUnwrap()

    expect(judged).toMatchObject({
      kind: 'write',
      write: { values: { body: 'hello' }, peers: ['9'] },
    })

    const merged = judged.kind === 'write' ? judged.write.documents['body'] : undefined
    const after = LoroDoc.fromSnapshot(merged ?? new Uint8Array())
    const dependent = bodyEdit(after.export({ mode: 'snapshot' }), 9, (doc) =>
      doc.getText('text').insert(5, ', world'),
    )
    const next = judge({
      command: command({ documents: [dependent] }),
      stored: { ...stored, documents: { body: Uint8Array.from(merged ?? []) } },
    })._unsafeUnwrap()

    expect(next).toMatchObject({ kind: 'write', write: { values: { body: 'hello, world' } } })
  })

  it('takes an update whose operations the document holds already as a no-op', () => {
    const edit = bodyEdit(snapshot, 7, (doc) => doc.getText('text').insert(5, '!'))
    const once = judge({ command: command({ documents: [edit] }) })._unsafeUnwrap()
    const merged = once.kind === 'write' ? once.write.documents['body'] : undefined

    expect(
      judge({
        command: command({ documents: [edit] }),
        stored: { ...stored, documents: { body: Uint8Array.from(merged ?? []) } },
      })._unsafeUnwrap(),
    ).toEqual({ kind: 'no-change' })
  })
})

describe('judgeCommand, the authority', () => {
  const bobs: StoredRow = { ...stored, values: { ...stored.values, author: 'member:idn_bob' } }
  const newer = command({ sets: [{ field: 'tag', value: 'mine', stamp: stamp(3) }] })

  it("refuses a member's change of another's row as forbidden, and lets an admin change it", () => {
    expect(refusalOf(judge({ command: newer, stored: bobs }))).toBe('forbidden')
    expect(judge({ command: newer, stored: bobs, member: ada })._unsafeUnwrap().kind).toBe('write')
  })

  it('lets a command that changes nothing through on the right to read alone, and answers it no-change', () => {
    const replay = command({ sets: [{ field: 'tag', value: 'draft', stamp: stamp(2) }] })

    expect(judge({ command: replay, stored: bobs })._unsafeUnwrap()).toEqual({ kind: 'no-change' })
  })

  it("removes a row its owner deletes, and refuses another member's delete as forbidden", () => {
    const remove = command({ op: 'delete' })

    expect(judge({ command: remove })._unsafeUnwrap()).toEqual({ kind: 'remove' })
    expect(refusalOf(judge({ command: remove, member: bob }))).toBe('forbidden')
  })

  it('judges a create on the row as it will be: its own author, its body from its document', () => {
    const create = command({
      op: 'create',
      seed: 'seed-1',
      sets: [{ field: 'author', value: 'member:idn_ann', stamp: stamp(1) }],
      documents: [bodyEdit(new Uint8Array(), 7, (doc) => doc.getText('text').insert(0, 'hi'))],
    })
    const judged = judge({ command: create, stored: undefined })._unsafeUnwrap()

    expect(judged).toMatchObject({
      kind: 'write',
      write: {
        create: true,
        values: { author: 'member:idn_ann', body: 'hi' },
        stamps: { author: stamp(1) },
        peers: ['7'],
      },
    })
  })
})
