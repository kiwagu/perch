// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'

import { installUiHelper, renderedAnchors, renderedRows } from './ui-contract'

afterEach(() => {
  document.body.innerHTML = ''
  delete window.__perch
})

describe('renderedAnchors', () => {
  it('lists the anchors of the page in document order, with their attributes and visibility', () => {
    document.body.innerHTML = `
      <span data-testid="app-shell.status" data-state="ready"></span>
      <div hidden><button data-testid="x.y.z-button" data-code="saved">Save</button></div>
      <ul><li data-testid="x.y.row-item" data-id="nte_1" data-value="small">One</li></ul>
      <p>no anchor</p>`

    expect(renderedAnchors(document, new URL('https://localhost/sign-in?next=%2Fme'))).toEqual({
      url: 'https://localhost/sign-in?next=%2Fme',
      anchors: [
        { anchor: 'app-shell.status', kind: 'status', state: 'ready', visible: true },
        { anchor: 'x.y.z-button', kind: 'button', code: 'saved', visible: false },
        {
          anchor: 'x.y.row-item',
          kind: 'item',
          dataId: 'nte_1',
          dataValue: 'small',
          visible: true,
        },
      ],
    })
  })
  it('sees an element hidden by its style as not visible', () => {
    document.body.innerHTML = `
      <section style="display: none"><span data-testid="x.y.cell"></span></section>
      <span data-testid="x.z.badge" style="visibility: hidden"></span>`

    expect(
      renderedAnchors(document, window.location).anchors.map(({ visible }) => visible),
    ).toEqual([false, false])
  })
  it('reports the row facts of an item and, on each anchor inside it, the item it sits in', () => {
    document.body.innerHTML = `
      <ul data-testid="x.y.list">
        <li data-testid="x.y.item" data-id="nte_1" data-row-visibility="private" data-row-author="idn_a">
          <button data-testid="x.y.publish-button"></button>
        </li>
      </ul>`

    expect(renderedAnchors(document, window.location).anchors).toEqual([
      { anchor: 'x.y.list', kind: 'list', visible: true },
      {
        anchor: 'x.y.item',
        kind: 'item',
        dataId: 'nte_1',
        row: { visibility: 'private', author: 'idn_a' },
        visible: true,
      },
      {
        anchor: 'x.y.publish-button',
        kind: 'button',
        entry: { anchor: 'x.y.item', id: 'nte_1' },
        visible: true,
      },
    ])
  })
  it('ties an anchor to the nearest item around it, never to itself or to an element with no anchor', () => {
    document.body.innerHTML = `
      <div data-testid="x.y.outer-item" data-id="o1">
        <div data-testid="x.y.inner-item" data-id="i1">
          <button data-testid="x.y.open-button"></button>
        </div>
      </div>
      <div data-id="z"><span data-testid="x.z.badge"></span></div>`

    const { anchors } = renderedAnchors(document, window.location)

    expect(anchors.map(({ anchor, entry }) => ({ anchor, entry }))).toEqual([
      { anchor: 'x.y.outer-item', entry: undefined },
      { anchor: 'x.y.inner-item', entry: { anchor: 'x.y.outer-item', id: 'o1' } },
      { anchor: 'x.y.open-button', entry: { anchor: 'x.y.inner-item', id: 'i1' } },
      { anchor: 'x.z.badge', entry: undefined },
    ])
    expect(anchors.filter((one) => 'entry' in one).map(({ anchor }) => anchor)).toEqual([
      'x.y.inner-item',
      'x.y.open-button',
    ])
  })
})

describe('renderedRows', () => {
  it('stays the same while the rows do, and changes when a fact changes or an item comes or goes', () => {
    document.body.innerHTML = '<p data-testid="x.y.empty-message"></p>'
    expect(renderedRows(document)).toBe('[]')

    document.body.innerHTML = `
      <ul data-testid="x.y.list">
        <li data-testid="x.y.item" data-id="nte_1" data-row-visibility="private" class="a">
          <button data-testid="x.y.publish-button" data-state="idle"></button>
        </li>
      </ul>`
    const first = renderedRows(document)
    const item = document.querySelector('[data-id="nte_1"]')
    const button = document.querySelector('button')

    item?.setAttribute('class', 'b')
    button?.setAttribute('data-state', 'busy')
    expect(renderedRows(document)).toBe(first)

    item?.setAttribute('data-row-visibility', 'organisation')
    const changed = renderedRows(document)

    expect(changed).not.toBe(first)

    item?.remove()
    expect(renderedRows(document)).not.toBe(changed)
  })
  it('changes when an item with no row fact comes to an empty list', () => {
    document.body.innerHTML = '<ul data-testid="x.y.list"></ul>'
    const empty = renderedRows(document)

    document
      .querySelector('ul')
      ?.insertAdjacentHTML('beforeend', '<li data-testid="x.y.item" data-id="nte_1"></li>')

    expect(renderedRows(document)).not.toBe(empty)
  })
  it('changes when an item with neither data-id nor a row fact comes to an empty list', () => {
    document.body.innerHTML = '<ul data-testid="x.y.list"></ul>'
    const empty = renderedRows(document)

    document
      .querySelector('ul')
      ?.insertAdjacentHTML('beforeend', '<li data-testid="x.y.item"></li>')

    expect(renderedRows(document)).not.toBe(empty)
  })
})

describe('installUiHelper', () => {
  it('puts the helper on window.__perch.ui, reading the page at each call', () => {
    installUiHelper(window)
    document.body.innerHTML = '<span data-testid="app-shell.status" data-state="opening"></span>'

    expect(window.__perch?.ui.anchors()).toEqual({
      url: window.location.href,
      anchors: [{ anchor: 'app-shell.status', kind: 'status', state: 'opening', visible: true }],
    })
  })
})
