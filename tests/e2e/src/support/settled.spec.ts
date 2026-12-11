import { describe, expect, it } from 'bun:test'

import type { SettledState } from '@workspace/ui-contract/anchors'

import { settledReportOf } from './settled'

/** A report with every part the per-item check reads. */
const REPORT: SettledState = {
  screen: 'organisation.notes',
  value: { viewing: 'list' },
  page: {
    url: 'https://perch.test/acme/notes',
    anchors: [
      { anchor: 'app-shell.status', kind: 'status', state: 'ready', visible: true },
      {
        anchor: 'organisation.notes.item',
        kind: 'item',
        dataId: 'nte_1',
        dataValue: 'small',
        row: { visibility: 'private', author: 'idn_a' },
        visible: true,
      },
      {
        anchor: 'organisation.notes.publish-button',
        kind: 'button',
        code: 'saved',
        entry: { anchor: 'organisation.notes.item', id: 'nte_1' },
        visible: true,
      },
    ],
  },
  reader: { id: 'idn_a', roles: ['identity', 'admin'], organisationRoles: ['admin'] },
}

describe('settledReportOf', () => {
  it("keeps what the per-item check reads: each anchor's state, data-id, data-value, row facts and item, and the reader", () => {
    expect(settledReportOf(REPORT)).toEqual(REPORT)
  })

  it('refuses a report that is not one', () => {
    const { page: _page, ...pageless } = REPORT

    expect(() => settledReportOf(pageless)).toThrow()
    expect(() => settledReportOf({ ...REPORT, reader: { id: 1 } })).toThrow()
  })
})
