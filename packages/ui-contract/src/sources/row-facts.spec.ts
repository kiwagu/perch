import { describe, expect, it } from 'vitest'

import { sampleContract } from '../check/contract.fixture'
import { type AnchorDef, formatProblem, type Model, type ScreensFile } from '../files'

import { collectFromSource } from './collect'
import { compareWithContract } from './compare'

const { vocabulary, screens: sample, model: sampleModel } = sampleContract()

/** A list of things whose item holds a publish button shown by its row's visibility. */
function screensWith(anchors: ScreensFile['screens'][number]['anchors']): ScreensFile {
  return {
    ...sample,
    screens: [
      {
        id: 'sample',
        title: 'Things',
        description: 'The things of the sample.',
        frame: true,
        bindings: [],
        flag: null,
        entry: ['sample.list'],
        anchors: {
          'sample.list': { kind: 'list' },
          'sample.list.thing-item': { kind: 'item', dataId: 'thing' },
          ...anchors,
        },
      },
    ],
    files: ['contract/domain/screens/__root.yaml'],
  }
}

const PUBLISH: Record<string, AnchorDef> = {
  'sample.list.publish-button': {
    kind: 'button',
    own: true,
    entry: { visibility: ['private'] },
  },
}

/** The sample's model with `thing` owned by `author` and a `visibility` enum, read by rows when given. */
function model(read?: { roles: string[]; visibleBy?: string }): Model {
  const thing = sampleModel.entities['thing']

  if (thing === undefined) {
    throw new Error('the sample lost thing')
  }

  return {
    ...sampleModel,
    entities: {
      thing: {
        ...thing,
        owner: 'author',
        ...(read === undefined ? {} : { read }),
        fields: {
          ...thing.fields,
          author: { type: 'string', readonly: true },
          visibility: { type: 'string', enum: ['private', 'organisation'], readonly: false },
          kind: { type: 'string', enum: ['a', 'b'], readonly: false },
        },
      },
    },
  }
}

/** A view that renders the item with the row attributes given and the button inside it. */
const view = (rowAttributes: string) =>
  collectFromSource(
    [
      'export const Thing = ({ thing }) => (',
      `  <li data-testid="sample.list.thing-item" data-id={thing.id}${rowAttributes}>`,
      '    <button data-testid="sample.list.publish-button" />',
      '  </li>',
      ')',
    ].join('\n'),
    'apps/web/src/thing.tsx',
  )

const rowProblems = (
  rowAttributes: string,
  anchors: Record<string, AnchorDef> = PUBLISH,
  options: { ahead?: boolean; read?: { roles: string[]; visibleBy?: string } } = {},
) =>
  compareWithContract([view(rowAttributes)], screensWith(anchors), vocabulary, {
    ...(options.ahead === undefined ? {} : { ahead: options.ahead }),
    model: model(options.read),
  })
    .map(formatProblem)
    .filter((line) => line.includes('data-row-'))

describe('the row facts an item renders for the entry conditions under it', () => {
  it('wants the field each condition reads and the owner the own of the anchor reads, on the item', () => {
    expect(rowProblems('')).toEqual([
      "apps/web/src/thing.tsx:2: sample.list.thing-item renders no data-row-author, the owner of its row, which the own of sample.list.publish-button reads: add data-row-author={<the row's author>}",
      "apps/web/src/thing.tsx:2: sample.list.thing-item renders no data-row-visibility, which the entry condition of sample.list.publish-button reads: add data-row-visibility={<the row's visibility>}",
    ])
  })

  it('passes an item that renders them, as expressions or literals', () => {
    expect(
      rowProblems(' data-row-visibility={thing.visibility} data-row-author={thing.author}'),
    ).toEqual([])
    expect(rowProblems(' data-row-visibility="private" data-row-author={thing.author}')).toEqual([])
  })

  it('wants the owner for an entity with a read rule, though no anchor under the item is own', () => {
    expect(
      rowProblems(
        ' data-row-visibility={thing.visibility}',
        { 'sample.list.draft-badge': { kind: 'badge', entry: { visibility: ['private'] } } },
        { read: { roles: ['member'] } },
      ),
    ).toEqual([
      "apps/web/src/thing.tsx:2: sample.list.thing-item renders no data-row-author, the owner of its row, which the read rule of thing reads: add data-row-author={<the row's author>}",
    ])
  })

  it('lets the item lag in ahead mode, and wants nothing of an item with no entry condition under it', () => {
    expect(rowProblems('', PUBLISH, { ahead: true })).toEqual([])
    expect(
      rowProblems('', { 'sample.list.publish-button': { kind: 'button', own: true } }),
    ).toEqual([])
  })

  it("wants the read rule's visible field, whatever field the condition under the item names", () => {
    expect(
      rowProblems(
        ' data-row-kind={thing.kind} data-row-author={thing.author}',
        { 'sample.list.kind-badge': { kind: 'badge', entry: { kind: ['a'] } } },
        { read: { roles: ['member'], visibleBy: 'visibility' } },
      ),
    ).toEqual([
      "apps/web/src/thing.tsx:2: sample.list.thing-item renders no data-row-visibility, which the read rule of thing reads: add data-row-visibility={<the row's visibility>}",
    ])
  })
})
