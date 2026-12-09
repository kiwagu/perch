import { describe, expect, it } from 'vitest'

import { formatProblem } from '../files'

import type { Contract } from './contract'
import { sampleContract, screenIn } from './contract.fixture'
import { entryConditionProblems } from './entry-conditions'
import { screensProblems } from './screens'

const FILE = 'contract/domain/screens/sample/$key.yaml:1'

/**
 * The sample with a `visibility` enum on `thing`, whose item `sample.thing-item` holds every
 * anchor of its part, and the anchors given added to the sample screen.
 */
function withAnchors(anchors: Record<string, object>): Contract {
  const contract = sampleContract()
  const thing = contract.model.entities['thing']

  if (thing === undefined) {
    throw new Error('the sample lost thing')
  }

  thing.fields['visibility'] = {
    type: 'string',
    enum: ['private', 'organisation'],
    default: 'private',
    readonly: false,
    crdt: 'none',
  }
  Object.assign(screenIn(contract, 'sample').anchors, anchors)

  return contract
}

const printed = (anchors: Record<string, object>): string[] =>
  entryConditionProblems(withAnchors(anchors)).map(formatProblem)

const PRIVATE = { visibility: ['private'] }

describe('entryConditionProblems', () => {
  it('takes a condition on a button and a badge inside an item that names its entity, with own and roles', () => {
    expect(
      printed({
        'sample.publish-button': { kind: 'button', own: true, roles: ['member'], entry: PRIVATE },
        'sample.draft-badge': { kind: 'badge', entry: { visibility: ['private', 'organisation'] } },
      }),
    ).toEqual([])
  })

  it('refuses a condition on an anchor in no item, and on the item itself', () => {
    const NOT_IN =
      'entry holds on the row of the item it sits in: declare it on an anchor inside an item or a row with a dataId'

    expect(printed({ 'sample.extra.note-button': { kind: 'button', entry: PRIVATE } })).toEqual([
      `${FILE}: anchors["sample.extra.note-button"].entry: ${NOT_IN}`,
    ])
    expect(
      printed({ 'sample.thing-item': { kind: 'item', dataId: 'thing', entry: PRIVATE } }),
    ).toEqual([`${FILE}: anchors["sample.thing-item"].entry: ${NOT_IN}`])
    expect(printed({ 'sample.list': { kind: 'list', entry: PRIVATE } })).toEqual([
      `${FILE}: anchors["sample.list"].entry: ${NOT_IN}`,
    ])
  })

  it('refuses a condition inside an item that names no entity of the model', () => {
    expect(
      printed({
        'sample.other.row-item': { kind: 'item' },
        'sample.other.x-button': { kind: 'button', entry: PRIVATE },
        'sample.third.row-item': { kind: 'item', dataId: 'nothing' },
        'sample.third.y-button': { kind: 'button', entry: PRIVATE },
      }),
    ).toEqual([
      `${FILE}: anchors["sample.other.x-button"].entry: entry reads the row of "sample.other.row-item", which has no dataId: give the item the entity it shows`,
      `${FILE}: anchors["sample.third.y-button"].entry: entry reads the row of "sample.third.row-item", whose dataId "nothing" is no entity of the model: give the item the entity it shows`,
    ])
  })

  it('refuses a field the entity lacks, a field with no enum, a value outside it, no value and a value twice', () => {
    expect(
      printed({
        'sample.a-badge': { kind: 'badge', entry: { visiblity: ['private'] } },
        'sample.b-badge': { kind: 'badge', entry: { title: ['x'] } },
        'sample.c-badge': { kind: 'badge', entry: { visibility: ['public'] } },
        'sample.d-badge': { kind: 'badge', entry: { visibility: [] } },
        'sample.e-badge': { kind: 'badge', entry: { visibility: ['private', 'private'] } },
      }),
    ).toEqual([
      `${FILE}: anchors["sample.a-badge"].entry.visiblity: "visiblity" is no field of thing`,
      `${FILE}: anchors["sample.b-badge"].entry.title: "title" of thing has no enum: an entry condition names values of an enum field`,
      `${FILE}: anchors["sample.c-badge"].entry.visibility[0]: "public" is no value of thing.visibility: private, organisation`,
      `${FILE}: anchors["sample.d-badge"].entry.visibility: names no value: list the values of thing.visibility it shows under`,
      `${FILE}: anchors["sample.e-badge"].entry.visibility[1]: "private" is named twice`,
    ])
  })

  it('refuses a condition that names no field', () => {
    expect(printed({ 'sample.a-badge': { kind: 'badge', entry: {} } })).toEqual([
      `${FILE}: anchors["sample.a-badge"].entry: names no field: name a field of thing with the values it shows under, or remove entry`,
    ])
  })

  it('runs among the rules of the screens check', () => {
    expect(
      screensProblems(
        withAnchors({ 'sample.extra.note-button': { kind: 'button', entry: PRIVATE } }),
      ).map(formatProblem),
    ).toContain(
      `${FILE}: anchors["sample.extra.note-button"].entry: entry holds on the row of the item it sits in: declare it on an anchor inside an item or a row with a dataId`,
    )
  })
})
