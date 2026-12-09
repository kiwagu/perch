import { describe, expect, it } from 'vitest'

import { annotatedReadRule, type ReadRuleContext } from './read-rule'

const VISIBILITY = {
  name: 'visibility',
  kind: 'string',
  assert: "$value INSIDE ['private', 'organisation']",
  default: "'private'",
}

/** A tenant table owned by `author`, with a well-formed `visibility` field, changed as given. */
const context = (over: Partial<ReadRuleContext> = {}): ReadRuleContext => ({
  region: 'tenant',
  owner: 'author',
  serverOwned: false,
  fields: [
    { name: 'author', kind: 'record<member>' },
    { name: 'text', kind: 'string' },
    VISIBILITY,
  ],
  readonlyFields: ['author'],
  ...over,
})

/** The rule and the problems of a table whose `-- @read` lines are `values`, or that has none. */
function read(values: readonly string[] | undefined, over: Partial<ReadRuleContext> = {}) {
  const problems: string[] = []
  const own = new Map<string, readonly string[]>(values === undefined ? [] : [['read', values]])
  const rule = annotatedReadRule('note', own, context(over), problems)

  return { rule, problems }
}

const VISIBLE_FORM =
  "table note: -- @read visible:visibility needs visibility declared TYPE string DEFAULT 'private' ASSERT $value IN ['private', 'organisation']"

/** The `visibility` field changed as given. */
const visibility = (field: {
  kind?: string
  assert?: string | undefined
  default?: string | undefined
}) =>
  context().fields.map((each) => (each.name === 'visibility' ? { ...VISIBILITY, ...field } : each))

describe('annotatedReadRule', () => {
  it('reads the roles that read every row', () => {
    expect(read(['admin, member'])).toEqual({
      rule: { roles: ['admin', 'member'] },
      problems: [],
    })
  })

  it('reads the field whose organisation value lets every member read the row', () => {
    expect(read(['admin, visible:visibility'])).toEqual({
      rule: { roles: ['admin'], visibleBy: 'visibility' },
      problems: [],
    })
  })

  it('answers with nothing for a table without the annotation', () => {
    expect(read(undefined)).toEqual({ rule: undefined, problems: [] })
  })

  it('takes a role that has no write grant on the table, since reading needs none', () => {
    expect(read(['member']).rule).toEqual({ roles: ['member'] })
  })

  it('refuses the annotation on a table outside the tenant region', () => {
    for (const region of ['private', undefined]) {
      expect(read(['admin'], { region })).toEqual({
        rule: undefined,
        problems: ['table note: -- @read belongs to a tenant table (-- @region tenant)'],
      })
    }
  })

  it('refuses the annotation on a table with no owner', () => {
    expect(read(['admin'], { owner: undefined })).toEqual({
      rule: undefined,
      problems: [
        'table note: -- @read needs -- @owner <field>: the owner reads and manages its own rows',
      ],
    })
  })

  it('refuses a source that is neither a role of the organisation nor a visible field', () => {
    for (const source of ['owner', 'guest', 'operator', 'visible:']) {
      expect(read([`admin, ${source}`]), source).toEqual({
        rule: undefined,
        problems: [
          `table note: -- @read ${source}: a source is a role of the organisation (member, admin) or visible:<field>; the owner is never listed`,
        ],
      })
    }
  })

  it('refuses the annotation twice, a source twice, two visible fields and no source', () => {
    expect(read(['admin', 'member']).problems).toEqual(['table note: -- @read is declared twice'])
    expect(read(['admin, admin']).problems).toEqual(['table note: -- @read names admin twice'])
    expect(read(['visible:visibility, visible:visibility']).problems).toEqual([
      'table note: -- @read names visible:visibility twice',
    ])
    expect(
      read(['visible:visibility, visible:text'], {
        fields: [...context().fields, { ...VISIBILITY, name: 'shared' }],
      }).problems,
    ).toEqual(['table note: -- @read names more than one visible:<field>'])
    expect(read(['']).problems).toEqual(['table note: -- @read names no source'])
    expect(read([' , ']).problems).toEqual(['table note: -- @read names no source'])
  })

  it('refuses a visible field that is not a top-level string of private and organisation, private by default', () => {
    const wrong: ReadonlyArray<[string, Partial<ReadRuleContext>, string?]> = [
      ['missing', { fields: context().fields.filter(({ name }) => name !== 'visibility') }],
      [
        'nested',
        { fields: [...context().fields, { ...VISIBILITY, name: 'meta.visibility' }] },
        'meta.visibility',
      ],
      ['optional', { fields: visibility({ kind: 'option<string>' }) }],
      ['a literal union', { fields: visibility({ kind: "'private' | 'organisation'" }) }],
      [
        'a third member',
        { fields: visibility({ assert: "$value INSIDE ['private', 'organisation', 'team']" }) },
      ],
      ['one member', { fields: visibility({ assert: "$value INSIDE ['private']" }) }],
      [
        'another clause',
        {
          fields: visibility({
            assert: "$value INSIDE ['private', 'organisation'] AND string::len($value) > 1",
          }),
        },
      ],
      [
        'an or',
        {
          fields: visibility({
            assert: "$value INSIDE ['private', 'organisation'] OR $value = NONE",
          }),
        },
      ],
      ['no assert', { fields: visibility({ assert: undefined }) }],
      ['another default', { fields: visibility({ default: "'organisation'" }) }],
      ['no default', { fields: visibility({ default: undefined }) }],
    ]

    for (const [what, over, field = 'visibility'] of wrong) {
      expect(read([`admin, visible:${field}`], over), what).toEqual({
        rule: undefined,
        problems: [VISIBLE_FORM.replaceAll('visibility', field)],
      })
    }
  })

  it('takes the visible field with its two values in either order', () => {
    expect(
      read(['admin, visible:visibility'], {
        fields: visibility({ assert: "$value INSIDE ['organisation', 'private']" }),
      }),
    ).toEqual({ rule: { roles: ['admin'], visibleBy: 'visibility' }, problems: [] })
  })

  it('refuses a visible field the owner could never change', () => {
    expect(
      read(['admin, visible:visibility'], { readonlyFields: ['author', 'visibility'] }),
    ).toEqual({
      rule: undefined,
      problems: [
        'table note: -- @read visible:visibility: visibility is -- @readonly, so the owner could never share the row',
      ],
    })
  })

  it('refuses the annotation on a server-owned table', () => {
    expect(read(['admin'], { serverOwned: true })).toEqual({
      rule: undefined,
      problems: [
        'table note: -- @read and -- @server-owned do not go together: the server alone writes a server-owned table',
      ],
    })
  })
})
