import { describe, expect, it } from 'vitest'

import { MODEL_FILE, type ModelEntity } from '../files'

import { sampleContract } from './contract.fixture'
import { readRuleProblems } from './read-rules'
import { contractProblems } from './run'

const VISIBILITY = {
  type: 'string',
  enum: ['private', 'organisation'],
  default: 'private',
  readonly: false,
  crdt: 'none' as const,
}

/** The sample with `thing` owned by `author`, with a well-formed `visibility`, changed as given. */
function reading(change: (thing: ModelEntity) => void) {
  const contract = sampleContract()
  const thing = contract.model.entities['thing']

  if (thing === undefined) {
    throw new Error('the sample lost thing')
  }

  contract.vocabulary.roles['admin'] = 'an administrator'
  thing.owner = 'author'
  thing.fields['author'] = { type: 'string', readonly: true, record: 'member' }
  thing.fields['visibility'] = { ...VISIBILITY }
  change(thing)

  return contract
}

const problems = (change: (thing: ModelEntity) => void) =>
  readRuleProblems(reading(change)).map(({ file, message }) => {
    expect(file).toBe(MODEL_FILE)

    return message
  })

const AT = '$defs.thing["x-perch"].read'
const FORM =
  'declare it as { "type": "string", "enum": ["private", "organisation"], "default": "private", "x-perch": { "crdt": "none" } }'

describe('readRuleProblems', () => {
  it('takes the roles that read every entry, and a visible field of the accepted form', () => {
    expect(
      problems((thing) => Object.assign(thing, { read: { roles: ['admin', 'member'] } })),
    ).toEqual([])
    expect(
      problems((thing) =>
        Object.assign(thing, { read: { roles: ['admin'], visibleBy: 'visibility' } }),
      ),
    ).toEqual([])
    expect(problems(() => undefined)).toEqual([])
  })

  it('takes a role with no write grant, since reading needs none', () => {
    expect(
      problems((thing) => {
        thing.can = { admin: { create: 'any' } }
        Object.assign(thing, { read: { roles: ['member'] } })
      }),
    ).toEqual([])
  })

  it('takes a role of the platform, which only strict parity with the schema refuses', () => {
    expect(problems((thing) => Object.assign(thing, { read: { roles: ['operator'] } }))).toEqual([])
  })

  it('refuses a read rule on an entity of the private region', () => {
    expect(
      problems((thing) => {
        thing.region = 'private'
        Object.assign(thing, { read: { roles: ['admin'] } })
      }),
    ).toEqual([
      `${AT}: a read rule belongs to an entity of the organisation's region: region tenant`,
    ])
  })

  it('refuses a read rule on an entity with no owner', () => {
    expect(
      problems((thing) => {
        delete thing.owner
        Object.assign(thing, { read: { roles: ['admin'] } })
      }),
    ).toEqual([
      `${AT}: a read rule needs owner, the field naming the owner, who reads and manages its own entries`,
    ])
  })

  it('refuses a read rule with no source', () => {
    expect(problems((thing) => Object.assign(thing, { read: { roles: [] } }))).toEqual([
      `${AT}: names no source: list a role under roles, or a field under visibleBy`,
    ])
  })

  it('refuses a role no member of an organisation holds, and a role named twice', () => {
    for (const role of ['guest', 'identity']) {
      expect(
        problems((thing) => Object.assign(thing, { read: { roles: ['admin', role] } })),
      ).toEqual([
        `${AT}.roles: read.roles names "${role}", which no member of an organisation holds: name an organisation's role`,
      ])
    }
    expect(
      problems((thing) => Object.assign(thing, { read: { roles: ['member', 'member'] } })),
    ).toEqual([`${AT}.roles: read.roles names "member" twice`])
  })

  it('refuses a visible field that is missing or not a string of private and organisation, private by default', () => {
    const wrong: ReadonlyArray<[string, (thing: ModelEntity) => void]> = [
      ['missing', (thing) => delete thing.fields['visibility']],
      [
        'an integer',
        (thing) => Object.assign(thing.fields['visibility'] ?? {}, { type: 'integer' }),
      ],
      ['no type', (thing) => delete thing.fields['visibility']?.type],
      [
        'a third value',
        (thing) =>
          Object.assign(thing.fields['visibility'] ?? {}, {
            enum: ['private', 'organisation', 'team'],
          }),
      ],
      [
        'one value',
        (thing) => Object.assign(thing.fields['visibility'] ?? {}, { enum: ['private'] }),
      ],
      ['no enum', (thing) => delete thing.fields['visibility']?.enum],
      [
        'another default',
        (thing) => Object.assign(thing.fields['visibility'] ?? {}, { default: 'organisation' }),
      ],
      ['no default', (thing) => delete thing.fields['visibility']?.default],
    ]

    for (const [what, change] of wrong) {
      expect(
        problems((thing) => {
          change(thing)
          Object.assign(thing, { read: { roles: ['admin'], visibleBy: 'visibility' } })
        }),
        what,
      ).toEqual([`${AT}.visibleBy: read.visibleBy names "visibility": ${FORM}`])
    }
  })

  it('takes the visible field with its two values in either order', () => {
    expect(
      problems((thing) => {
        Object.assign(thing.fields['visibility'] ?? {}, { enum: ['organisation', 'private'] })
        Object.assign(thing, { read: { roles: ['admin'], visibleBy: 'visibility' } })
      }),
    ).toEqual([])
  })

  it('refuses a visible field the owner could never change', () => {
    expect(
      problems((thing) => {
        Object.assign(thing.fields['visibility'] ?? {}, { readonly: true })
        Object.assign(thing, { read: { roles: ['admin'], visibleBy: 'visibility' } })
      }),
    ).toEqual([
      `${AT}.visibleBy: read.visibleBy names "visibility", which is x-perch.readonly: the owner could never share the entry`,
    ])
  })

  it('runs among the rules of the contract check', () => {
    expect(
      contractProblems(
        reading((thing) => Object.assign(thing, { read: { roles: ['admin', 'guest'] } })),
      ).map(({ message }) => message),
    ).toContain(
      `${AT}.roles: read.roles names "guest", which no member of an organisation holds: name an organisation's role`,
    )
  })
})
