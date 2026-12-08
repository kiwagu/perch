import { describe, expect, it } from 'vitest'

import { type RenderedAnchor, type SettledState, settledStateSchema } from '../anchors'

import { buildManifest } from './build'
import { fixtureContract } from './manifest.fixture'
import { type SettledContract, settledProblems } from './settled'

const FLOW = {
  initial: 'idle',
  states: { idle: {}, editing: { meta: { renders: ['x.y.edit-textarea'] } } },
}

/** A note owned by its author, read by the admins, and by every member once published. */
const MODEL = {
  $defs: {
    note: {
      type: 'object',
      'x-perch': {
        table: 'note',
        region: 'tenant',
        id: 'nte',
        owner: 'author',
        read: { roles: ['admin'], visibleBy: 'visibility' },
        can: { member: { create: 'any' }, admin: { create: 'any' } },
        actions: {},
      },
      properties: {
        author: { type: 'string' },
        visibility: { type: 'string', enum: ['private', 'organisation'] },
      },
    },
  },
}

const CONTRACT: SettledContract = {
  screens: [{ id: 'x.y', flow: FLOW }],
  ids: {
    'x.y.list': { screen: 'x.y', kind: 'list' },
    'x.y.item': { screen: 'x.y', kind: 'item', dataId: 'note' },
    'x.y.publish-button': {
      screen: 'x.y',
      kind: 'button',
      own: true,
      entry: { visibility: ['private'] },
    },
    'x.y.unpublished-badge': { screen: 'x.y', kind: 'badge', entry: { visibility: ['private'] } },
    'x.y.edit-textarea': { screen: 'x.y', kind: 'textarea', own: true },
  },
  model: MODEL,
}

const AUTHOR = { id: 'member:a', roles: ['identity', 'member'], organisationRoles: ['member'] }
const ADMIN = { id: 'member:b', roles: ['identity', 'admin'], organisationRoles: ['admin'] }
const MEMBER = { id: 'member:c', roles: ['identity', 'member'], organisationRoles: ['member'] }
/** A signed-in reader who belongs to no organisation the page shows. */
const OUTSIDER = { id: 'member:z', roles: ['identity'], organisationRoles: [] }

const shown = (anchor: string): RenderedAnchor => ({ anchor, kind: 'x', visible: true })

/** A note's item with the row facts given. */
const item = (id: string, row?: Record<string, string>): RenderedAnchor => ({
  anchor: 'x.y.item',
  kind: 'item',
  dataId: id,
  ...(row === undefined ? {} : { row }),
  visible: true,
})

/** A private or published note of `author`. */
const note = (id: string, visibility: string, author = AUTHOR.id) =>
  item(id, { visibility, author })

/** `anchor` rendered in the item of note `id`. */
const under = (anchor: string, id: string, entry = 'x.y.item'): RenderedAnchor => ({
  anchor,
  kind: 'x',
  entry: { anchor: entry, id },
  visible: true,
})

/** Who reads the page, or `null` for a report that names nobody. */
type Reader = NonNullable<SettledState['reader']> | null

const settled = (
  anchors: RenderedAnchor[],
  reader: Reader,
  value: SettledState['value'] = 'idle',
): SettledState => ({
  screen: 'x.y',
  value,
  page: { url: 'https://stand.example.test/org', anchors: [shown('x.y.list'), ...anchors] },
  ...(reader === null ? {} : { reader }),
})

const problems = (
  anchors: RenderedAnchor[],
  reader: Reader = AUTHOR,
  value: SettledState['value'] = 'idle',
  contract: SettledContract = CONTRACT,
) => settledProblems(contract, settled(anchors, reader, value))

/** The author's page: one private note with its controls, one published. */
const AUTHORS_PAGE = [
  note('n1', 'private'),
  under('x.y.publish-button', 'n1'),
  under('x.y.unpublished-badge', 'n1'),
  note('n2', 'organisation'),
]

describe('a settled state held to the rows of its entries', () => {
  it('passes the controls and the badge on the private note of its author, none on the published one', () => {
    expect(problems(AUTHORS_PAGE)).toEqual([])
  })

  it('refuses a control visible on an entry whose row its condition refuses', () => {
    expect(problems([...AUTHORS_PAGE, under('x.y.publish-button', 'n2')])).toEqual([
      'x.y in idle: "x.y.publish-button" is visible on x.y.item n2, where it does not show: its visibility is organisation, not private',
    ])
  })

  it('refuses a badge missing on an entry whose row its condition holds', () => {
    expect(
      problems([
        note('n1', 'private'),
        under('x.y.publish-button', 'n1'),
        note('n2', 'organisation'),
      ]),
    ).toEqual([
      'x.y in idle: "x.y.unpublished-badge" is not visible on x.y.item n1, where it shows',
    ])
  })

  it('holds each entry alone: a control on the first note does not cover the second', () => {
    expect(
      problems([...AUTHORS_PAGE, note('n3', 'private'), under('x.y.unpublished-badge', 'n3')]),
    ).toEqual(['x.y in idle: "x.y.publish-button" is not visible on x.y.item n3, where it shows'])
  })

  it("wants an admin to see another member's private note with its badge and without its owner's control", () => {
    const page = [note('n1', 'private'), under('x.y.unpublished-badge', 'n1')]

    expect(problems(page, ADMIN)).toEqual([])
    expect(problems([...page, under('x.y.publish-button', 'n1')], ADMIN)).toEqual([
      'x.y in idle: "x.y.publish-button" is visible on x.y.item n1, where it does not show: its reader member:b does not own the row and no role of the reader\'s changes any entry',
    ])
  })

  it("refuses a row shown to a reader the entity's read rule does not let read it", () => {
    expect(problems([note('n1', 'private'), under('x.y.unpublished-badge', 'n1')], MEMBER)).toEqual(
      ['x.y in idle: x.y.item n1 shows a row its reader may not read'],
    )
    expect(problems([note('n2', 'organisation')], MEMBER)).toEqual([])
  })

  it('refuses an entry that reports no row fact a condition reads, or a value outside its enum', () => {
    expect(problems([item('n1'), under('x.y.unpublished-badge', 'n1')])).toEqual([
      'x.y in idle: x.y.item n1 reports no author on its row (data-row-author), which the entry conditions under it read',
      'x.y in idle: x.y.item n1 reports no visibility on its row (data-row-visibility), which the entry conditions under it read',
    ])
    expect(problems([note('n1', ''), under('x.y.unpublished-badge', 'n1')])).toEqual([
      'x.y in idle: x.y.item n1 reports visibility "", which is none of private, organisation',
    ])
  })

  it('refuses a state that reports no reader where an entry condition shows', () => {
    expect(problems(AUTHORS_PAGE, null)).toEqual([
      'x.y in idle: the settled state reports no reader, which the entry conditions of x.y.item need',
    ])
  })

  it('refuses an anchor tied to no item, to another item, or to an id no visible item has', () => {
    expect(
      problems([
        ...AUTHORS_PAGE,
        { anchor: 'x.y.publish-button', kind: 'x', visible: true },
        under('x.y.unpublished-badge', 'n2', 'x.y.other-item'),
        under('x.y.unpublished-badge', 'n9'),
      ]),
    ).toEqual([
      'x.y in idle: "x.y.publish-button" reports no item it sits in',
      'x.y in idle: "x.y.unpublished-badge" reports the item "x.y.other-item", but it sits in "x.y.item"',
      'x.y in idle: "x.y.unpublished-badge" reports x.y.item n9, which no visible item of the page is',
    ])
  })

  it('waives presence under the entry the state acts on, and holds every other entry and absence', () => {
    const editing = [
      note('n1', 'private'),
      under('x.y.edit-textarea', 'n1'),
      note('n3', 'private'),
      under('x.y.unpublished-badge', 'n3'),
    ]

    expect(problems(editing, AUTHOR, 'editing')).toEqual([
      'x.y in editing: "x.y.publish-button" is not visible on x.y.item n3, where it shows',
    ])
    expect(
      problems(
        [...editing, under('x.y.publish-button', 'n3'), under('x.y.unpublished-badge', 'n1')],
        AUTHOR,
        'editing',
      ),
    ).toEqual([])
  })

  it('gives exactly the problems of before for a screen with no entry condition, with or without a model', () => {
    const { model: _model, ...modelless } = CONTRACT
    const plain: SettledContract = {
      ...modelless,
      ids: {
        'x.y.list': { screen: 'x.y', kind: 'list' },
        'x.y.item': { screen: 'x.y', kind: 'item', dataId: 'note' },
        'x.y.publish-button': { screen: 'x.y', kind: 'button', own: true },
      },
    }
    const page = [item('n1'), shown('x.y.publish-button')]

    expect(problems(page, null, 'idle', plain)).toEqual([])
    expect(problems(page, null, 'idle', { ...plain, model: MODEL })).toEqual([])
  })

  it('refuses a screen with an entry condition the manifest gives no model for', () => {
    const { model: _model, ...modelless } = CONTRACT

    expect(problems(AUTHORS_PAGE, AUTHOR, 'idle', modelless)).toEqual([
      'x.y in idle: the manifest gives no model, which the entry conditions of x.y.item read',
    ])
  })

  it('reads the rules of the rows from a built manifest', () => {
    const contract = fixtureContract()
    const document = contract.model.document as { $defs: Record<string, Record<string, unknown>> }
    const thing = document.$defs['thing'] as { properties: Record<string, unknown> }
    const screen = contract.screens.screens.find(({ id }) => id === 'sample')

    if (screen === undefined) {
      throw new Error('the fixture has no sample screen')
    }

    thing.properties['visibility'] = { type: 'string', enum: ['private', 'organisation'] }
    screen.anchors['sample.list.row-item'] = { kind: 'item', dataId: 'thing' }
    screen.anchors['sample.list.draft-badge'] = {
      kind: 'badge',
      entry: { visibility: ['private'] },
    }

    const manifest = buildManifest({
      ...contract,
      product: { name: 'sample', version: '0.0.0', commit: null },
      now: new Date(0),
    })
    const report = (anchors: RenderedAnchor[]): SettledState => ({
      screen: 'sample',
      value: 'editing',
      page: { url: 'https://stand.example.test/sample', anchors },
      reader: AUTHOR,
    })
    const row = (visibility: string): RenderedAnchor => ({
      anchor: 'sample.list.row-item',
      kind: 'item',
      dataId: 't1',
      row: { visibility, author: AUTHOR.id },
      visible: true,
    })

    expect(settledProblems(manifest, report([row('private')]))).toContain(
      'sample in editing: "sample.list.draft-badge" is not visible on sample.list.row-item t1, where it shows',
    )
    expect(
      settledProblems(
        manifest,
        report([
          row('private'),
          {
            anchor: 'sample.list.draft-badge',
            kind: 'badge',
            entry: { anchor: 'sample.list.row-item', id: 't1' },
            visible: true,
          },
        ]),
      ).filter((line) => line.includes('row-item t1')),
    ).toEqual([])
  })
})

describe('settledStateSchema', () => {
  it('keeps what the page reports of each entry and its reader', () => {
    const report = settled(AUTHORS_PAGE, AUTHOR)

    expect(settledStateSchema.parse(report)).toEqual(report)
  })
})

describe('a settled state held to the rows of its entries, the fixes of the first review', () => {
  /** The flow also has a state that lists the publish button itself. */
  const LISTING: SettledContract = {
    ...CONTRACT,
    screens: [
      {
        id: 'x.y',
        flow: {
          ...FLOW,
          states: { ...FLOW.states, offering: { meta: { renders: ['x.y.publish-button'] } } },
        },
      },
    ],
    ids: {
      ...CONTRACT.ids,
      'x.y.new-textarea': { screen: 'x.y', kind: 'textarea' },
      'x.y.add-button': { screen: 'x.y', kind: 'button' },
    },
  }

  it('wants no item of an anchor of the part rendered outside the list, as the create form is', () => {
    expect(
      problems(
        [...AUTHORS_PAGE, shown('x.y.new-textarea'), shown('x.y.add-button')],
        AUTHOR,
        'idle',
        { ...CONTRACT, ids: LISTING.ids },
      ),
    ).toEqual([])
  })

  it('waives presence on no entry for a conditioned anchor the state lists', () => {
    expect(
      problems(
        [...AUTHORS_PAGE, note('n3', 'private'), under('x.y.publish-button', 'n3')],
        AUTHOR,
        'offering',
        LISTING,
      ),
    ).toEqual([
      'x.y in offering: "x.y.unpublished-badge" is not visible on x.y.item n3, where it shows',
    ])
  })

  it('waives presence only while one entry shows an anchor the state lists', () => {
    expect(
      problems(
        [
          note('n1', 'private'),
          under('x.y.edit-textarea', 'n1'),
          note('n3', 'private'),
          under('x.y.edit-textarea', 'n3'),
        ],
        AUTHOR,
        'editing',
      ),
    ).toEqual([
      'x.y in editing: "x.y.publish-button" is not visible on x.y.item n1, where it shows',
      'x.y in editing: "x.y.unpublished-badge" is not visible on x.y.item n1, where it shows',
      'x.y in editing: "x.y.publish-button" is not visible on x.y.item n3, where it shows',
      'x.y in editing: "x.y.unpublished-badge" is not visible on x.y.item n3, where it shows',
    ])
  })

  it("refuses a published row shown to a reader who holds no role of the organisation's", () => {
    expect(problems([note('n2', 'organisation')], OUTSIDER)).toEqual([
      'x.y in idle: x.y.item n2 shows a row its reader may not read',
    ])
  })

  /** A note of two enum fields, `kind` and `visibility`, its badge shown by `kind`. */
  function byKind(read: boolean): SettledContract {
    const note = MODEL.$defs.note
    const { read: _read, ...perch } = note['x-perch']

    return {
      screens: CONTRACT.screens,
      ids: {
        'x.y.list': { screen: 'x.y', kind: 'list' },
        'x.y.item': { screen: 'x.y', kind: 'item', dataId: 'note' },
        'x.y.kind-badge': { screen: 'x.y', kind: 'badge', entry: { kind: ['a'] } },
      },
      model: {
        $defs: {
          note: {
            ...note,
            'x-perch': read ? note['x-perch'] : perch,
            properties: { ...note.properties, kind: { type: 'string', enum: ['a', 'b'] } },
          },
        },
      },
    }
  }

  const kindItem = (row: Record<string, string>): RenderedAnchor[] => [
    item('n1', row),
    under('x.y.kind-badge', 'n1'),
  ]

  it("wants the read rule's visible field and the owner of an entity read by rows, whatever field the condition names", () => {
    expect(problems(kindItem({ kind: 'a' }), AUTHOR, 'idle', byKind(true))).toEqual([
      'x.y in idle: x.y.item n1 reports no author on its row (data-row-author), which the entry conditions under it read',
      'x.y in idle: x.y.item n1 reports no visibility on its row (data-row-visibility), which the entry conditions under it read',
    ])
  })

  it('wants no owner where no anchor is own and the entity has no read rule', () => {
    expect(problems(kindItem({ kind: 'a' }), AUTHOR, 'idle', byKind(false))).toEqual([])
  })

  it('shows a published row to a member of the organisation that holds neither a read nor a write grant', () => {
    const noteDef = MODEL.$defs.note
    const { can: _can, ...perch } = noteDef['x-perch']
    const visibleOnly: SettledContract = {
      ...CONTRACT,
      model: {
        $defs: {
          note: {
            ...noteDef,
            'x-perch': { ...perch, read: { roles: [], visibleBy: 'visibility' } },
          },
        },
      },
    }

    expect(problems([note('n2', 'organisation')], MEMBER, 'idle', visibleOnly)).toEqual([])
    expect(problems([note('n2', 'organisation')], OUTSIDER, 'idle', visibleOnly)).toEqual([
      'x.y in idle: x.y.item n2 shows a row its reader may not read',
    ])
  })

  it("judges an anchor's roles by every role the reader holds, a platform role included", () => {
    const operatorOnly: SettledContract = {
      ...CONTRACT,
      ids: {
        ...CONTRACT.ids,
        'x.y.audit-badge': {
          screen: 'x.y',
          kind: 'badge',
          roles: ['operator'],
          entry: { visibility: ['private'] },
        },
      },
    }
    const page = [...AUTHORS_PAGE, under('x.y.audit-badge', 'n1')]
    const operator = { ...AUTHOR, roles: ['identity', 'member', 'operator'] }

    expect(problems(page, operator, 'idle', operatorOnly)).toEqual([])
    expect(problems(page, AUTHOR, 'idle', operatorOnly)).toEqual([
      'x.y in idle: "x.y.audit-badge" is visible on x.y.item n1, where it does not show: its reader holds none of operator (x.y.audit-badge)',
    ])
  })

  it("judges a reader's membership by its roles in the organisation, never by a platform role", () => {
    expect(
      problems([note('n2', 'organisation')], {
        id: 'member:o',
        roles: ['identity', 'operator'],
        organisationRoles: [],
      }),
    ).toEqual(['x.y in idle: x.y.item n2 shows a row its reader may not read'])
  })

  it('wants every visible item it holds to report its own data-id, each once', () => {
    const bare: RenderedAnchor = {
      anchor: 'x.y.item',
      kind: 'item',
      row: { visibility: 'organisation', author: AUTHOR.id },
      visible: true,
    }

    expect(problems([...AUTHORS_PAGE, bare])).toEqual([
      'x.y in idle: a visible x.y.item reports no data-id, which tells its row apart',
    ])
    expect(problems([...AUTHORS_PAGE, note('n2', 'organisation')])).toEqual([
      'x.y in idle: two visible x.y.item report the data-id n2',
    ])
  })

  it('judges a with an anchor inherits from one outside the entries on the whole page', () => {
    const nested: SettledContract = {
      screens: CONTRACT.screens,
      model: MODEL,
      ids: {
        'x.y.list': { screen: 'x.y', kind: 'list', with: ['x.y.list.unpublished-badge'] },
        'x.y.list.item': { screen: 'x.y', kind: 'item', dataId: 'note' },
        'x.y.list.unpublish-button': {
          screen: 'x.y',
          kind: 'button',
          own: true,
          entry: { visibility: ['organisation'] },
        },
        'x.y.list.unpublished-badge': {
          screen: 'x.y',
          kind: 'badge',
          entry: { visibility: ['private'] },
        },
      },
    }
    const entry = (id: string, visibility: string): RenderedAnchor => ({
      ...note(id, visibility),
      anchor: 'x.y.list.item',
    })
    const page = [
      entry('n1', 'private'),
      under('x.y.list.unpublished-badge', 'n1', 'x.y.list.item'),
      entry('n2', 'organisation'),
      under('x.y.list.unpublish-button', 'n2', 'x.y.list.item'),
    ]

    expect(problems(page, AUTHOR, 'idle', nested)).toEqual([])
  })

  it("judges an anchor's with and without on the entry it is on", () => {
    const locking: SettledContract = {
      ...CONTRACT,
      ids: {
        ...CONTRACT.ids,
        'x.y.locked-badge': { screen: 'x.y', kind: 'badge' },
        'x.y.publish-button': {
          screen: 'x.y',
          kind: 'button',
          own: true,
          entry: { visibility: ['private'] },
          without: ['x.y.locked-badge'],
        },
      },
    }
    const locked = [
      note('n1', 'private'),
      under('x.y.unpublished-badge', 'n1'),
      under('x.y.locked-badge', 'n1'),
      note('n3', 'private'),
      under('x.y.unpublished-badge', 'n3'),
      under('x.y.publish-button', 'n3'),
    ]

    expect(problems(locked, AUTHOR, 'idle', locking)).toEqual([])
    expect(
      problems([...locked, under('x.y.publish-button', 'n1')], AUTHOR, 'idle', locking),
    ).toEqual([
      'x.y in idle: "x.y.publish-button" is visible on x.y.item n1, where it does not show: its with or without does not hold there',
    ])
    expect(
      problems(
        locked.filter(
          ({ anchor, entry }) => !(anchor === 'x.y.publish-button' && entry?.id === 'n3'),
        ),
        AUTHOR,
        'idle',
        locking,
      ),
    ).toEqual(['x.y in idle: "x.y.publish-button" is not visible on x.y.item n3, where it shows'])
  })
})
