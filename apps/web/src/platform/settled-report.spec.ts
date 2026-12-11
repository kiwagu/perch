// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  GUEST,
  type RenderedAnchor,
  SETTLED_STATE,
  type SettledState,
  settledStateSchema,
} from '@workspace/ui-contract/anchors'

import { holding } from './__fixtures__/router'
import { type ReaderSource, useSettledReader } from './settled-reader'
import {
  type PageAnimation,
  pageOf,
  reportSettled,
  type SettlingPage,
  settledValueOf,
  useSettledReport,
} from './settled-report'

/** The account `holding` signs in. */
const ANN = 'idn_0000000000000000.01m52pexcp'

/** Every report this file's pages received: each must parse as the engine's schema reads it. */
const received: SettledState[] = []

afterEach(() => {
  for (const report of received) {
    expect(settledStateSchema.parse(report)).toEqual(report)
  }

  received.length = 0
})

/** An animation that runs until the test ends it, `endTime` long (`Infinity`: endless). */
function animation(endTime: number) {
  let end = (): void => {}
  let state: AnimationPlayState = 'running'
  const finished = new Promise<unknown>((resolve) => {
    end = () => resolve(undefined)
  })
  const running: PageAnimation = {
    get playState() {
      return state
    },
    effect: { getComputedTiming: () => ({ endTime }) },
    finished,
  }

  return {
    running,
    end: () => {
      state = 'finished'
      end()
    },
  }
}

/**
 * A page whose frames the test paints, with `animations` running and the binding it exposes; its
 * anchors are a list the test edits, which the helper and the rows both read, and `watching`
 * holds the last change listener the report gave it, how many it gave and how many it stopped.
 */
function fakePage(animations: PageAnimation[] = [], bound = true) {
  const frames: (() => void)[] = []
  const reports: SettledState[] = []
  const anchors: RenderedAnchor[] = []
  const watching = { changed: (): void => {}, watches: 0, stops: 0 }
  const page: SettlingPage = {
    frame: (callback) => {
      frames.push(callback)
    },
    animations: () => animations,
    read: () => ({
      url: 'https://perch.test/sign-in',
      anchors: anchors.map((one) => ({ ...one })),
    }),
    rows: () =>
      JSON.stringify(anchors.map(({ anchor, dataId, row }) => [anchor, dataId ?? '', row ?? {}])),
    watch: (onChange) => {
      watching.changed = onChange
      watching.watches += 1

      return () => {
        watching.stops += 1
      }
    },
    report: bound
      ? (state) => {
          received.push(state)
          reports.push(state)
        }
      : undefined,
  }

  /** Paints every frame asked for until none is, then lets the promises run. */
  const paint = async () => {
    for (let frame = frames.shift(); frame !== undefined; frame = frames.shift()) {
      frame()
      await Promise.resolve()
    }

    await new Promise((resolve) => setTimeout(resolve, 0))
  }

  return { page, reports, paint, anchors, watching }
}

/** An item of the list `x.y.list` with `id`, and its visibility as a row fact when it has one. */
const item = (id: string | undefined, visibility?: string): RenderedAnchor => ({
  anchor: 'x.y.item',
  kind: 'item',
  ...(id === undefined ? {} : { dataId: id }),
  ...(visibility === undefined ? {} : { row: { visibility } }),
  visible: true,
})

const SETTLING = { screen: 'user.sign-in', value: 'sign-up', stays: () => true }

describe('settledValueOf', () => {
  it('keeps a state of the root as it is, and leaves out a region that is in no state', () => {
    expect(settledValueOf('sign-in')).toBe('sign-in')
    expect(
      settledValueOf({ viewing: { form: 'open', notes: undefined, list: { item: 'idle' } } }),
    ).toEqual({ viewing: { form: 'open', list: { item: 'idle' } } })
  })
})

describe('reportSettled', () => {
  it('reports the screen, the state and the page once the page has painted it', async () => {
    const { page, reports, paint } = fakePage()

    reportSettled(page, SETTLING)
    expect(reports).toEqual([])
    await paint()

    expect(reports).toEqual([
      {
        screen: 'user.sign-in',
        value: 'sign-up',
        page: { url: 'https://perch.test/sign-in', anchors: [] },
      },
    ])
  })

  it('waits for every animation that ends, and not for an endless one', async () => {
    const opening = animation(200)
    const spinner = animation(Infinity)
    const { page, reports, paint } = fakePage([opening.running, spinner.running])

    reportSettled(page, SETTLING)
    await paint()
    expect(reports).toEqual([])

    opening.end()
    await paint()

    expect(reports.map(({ value }) => value)).toEqual(['sign-up'])
  })

  it('reports nothing once the machine has left the state, or the stop ran first', async () => {
    const { page, reports, paint } = fakePage()

    reportSettled(page, { ...SETTLING, stays: () => false })
    reportSettled(page, SETTLING)()
    await paint()

    expect(reports).toEqual([])
  })

  it('carries the reader it is given, and leaves it out when it has none', async () => {
    const { page, reports, paint } = fakePage()
    const reader = { id: ANN, roles: ['identity', 'admin'], organisationRoles: ['admin'] }

    reportSettled(page, { ...SETTLING, reader })
    reportSettled(page, SETTLING)
    await paint()

    expect(reports.map((report) => report.reader)).toEqual([reader, undefined])
    expect('reader' in (reports[1] ?? {})).toBe(false)
  })

  it('reports the state again once the page settles with other row facts, while the machine stays in it', async () => {
    const { page, reports, paint, anchors, watching } = fakePage()

    anchors.push(item('nte_1', 'private'))
    reportSettled(page, SETTLING)
    await paint()
    anchors.splice(0, 1, item('nte_1', 'organisation'))
    watching.changed()
    await paint()

    expect(reports.map(({ page: shown }) => shown.anchors)).toEqual([
      [item('nte_1', 'private')],
      [item('nte_1', 'organisation')],
    ])
  })

  it('reports the state again when an item with no row fact, or with neither data-id nor a fact, comes to an empty list', async () => {
    const { page, reports, paint, anchors, watching } = fakePage()

    reportSettled(page, SETTLING)
    await paint()
    anchors.push(item('nte_1'))
    watching.changed()
    await paint()
    anchors.push(item(undefined))
    watching.changed()
    await paint()

    expect(reports.map(({ page: shown }) => shown.anchors)).toEqual([
      [],
      [item('nte_1')],
      [item('nte_1'), item(undefined)],
    ])
  })

  it('does not report again when a change leaves the row facts as they were', async () => {
    const { page, reports, paint, anchors, watching } = fakePage()

    anchors.push(item('nte_1', 'private'))
    reportSettled(page, SETTLING)
    await paint()
    watching.changed()
    await paint()

    expect(reports).toHaveLength(1)
  })

  it('reads the rows the page settles with: two changes before it settles make one report', async () => {
    const { page, reports, paint, anchors, watching } = fakePage()

    anchors.push(item('nte_1', 'private'))
    reportSettled(page, SETTLING)
    await paint()
    anchors.splice(0, 1, item('nte_1', 'organisation'))
    watching.changed()
    anchors.push(item('nte_2', 'private'))
    watching.changed()
    await paint()

    expect(reports.map(({ page: shown }) => shown.anchors)).toEqual([
      [item('nte_1', 'private')],
      [item('nte_1', 'organisation'), item('nte_2', 'private')],
    ])
  })

  it('reports a change that comes just as a pass has reported', async () => {
    const { page, reports, paint, anchors, watching } = fakePage()
    const racing: SettlingPage = {
      ...page,
      report: (state) => {
        page.report?.(state)

        // The page changes right after the second report, before the pass that sent it has ended.
        if (reports.length === 2) {
          queueMicrotask(() => {
            anchors.push(item('nte_3', 'private'))
            watching.changed()
          })
        }
      },
    }

    anchors.push(item('nte_1', 'private'))
    reportSettled(racing, SETTLING)
    await paint()
    anchors.push(item('nte_2', 'private'))
    watching.changed()
    await paint()
    await paint()

    expect(reports.map(({ page: shown }) => shown.anchors.length)).toEqual([1, 2, 3])
  })

  it('reports nothing more once stopped, or once the machine has left the state, and stops watching', async () => {
    const { page, reports, paint, anchors, watching } = fakePage()
    let stays = true
    const stop = reportSettled(page, { ...SETTLING, stays: () => stays })

    await paint()
    stays = false
    anchors.push(item('nte_1', 'private'))
    watching.changed()
    await paint()
    stays = true
    stop()
    anchors.push(item('nte_2', 'private'))
    watching.changed()
    await paint()

    expect(reports).toHaveLength(1)
    expect(watching).toMatchObject({ watches: 1, stops: 1 })
  })

  it('watches nothing without the binding', async () => {
    const { page, paint, watching } = fakePage([], false)

    reportSettled(page, SETTLING)()
    await paint()

    expect(watching).toMatchObject({ watches: 0, stops: 0 })
  })

  it('asks for no frame without the binding', async () => {
    const { page, paint } = fakePage([], false)
    let asked = false

    reportSettled(
      {
        ...page,
        frame: () => {
          asked = true
        },
      },
      SETTLING,
    )
    await paint()

    expect(asked).toBe(false)
  })
})

describe('pageOf', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('calls back when a row fact changes or an item is added or removed, not for another attribute', async () => {
    document.body.innerHTML = `
      <ul data-testid="x.y.list">
        <li data-testid="x.y.item" data-id="nte_1" data-row-visibility="private"></li>
      </ul>`
    let calls = 0
    const stop = pageOf(window).watch(() => {
      calls += 1
    })
    const one = document.querySelector('li')
    const delivered = () => new Promise((resolve) => setTimeout(resolve, 0))

    one?.setAttribute('class', 'opened')
    one?.setAttribute('data-state', 'busy')
    await delivered()
    expect(calls).toBe(0)

    one?.setAttribute('data-row-visibility', 'organisation')
    await delivered()
    expect(calls).toBe(1)

    document
      .querySelector('ul')
      ?.insertAdjacentHTML('beforeend', '<li data-testid="x.y.item" data-id="nte_2"></li>')
    await delivered()
    expect(calls).toBe(2)

    one?.remove()
    await delivered()
    expect(calls).toBe(3)

    stop()
    document.querySelector('li')?.setAttribute('data-row-visibility', 'private')
    await delivered()
    expect(calls).toBe(3)
  })
})

/** A session whose roles the test changes, telling the listeners of `by` as the session would. */
function changing(roles: readonly string[]) {
  let now = holding(roles)
  const heard = {
    subscribe: new Set<() => void>(),
    onRoles: new Set<() => void>(),
    subscribeMemberships: new Set<() => void>(),
  }
  const listen = (to: Set<() => void>, listener: () => void) => {
    to.add(listener)

    return () => {
      to.delete(listener)
    }
  }
  const source: ReaderSource = {
    current: () => now.current(),
    currentTenant: () => now.currentTenant(),
    roles: () => now.roles(),
    subscribe: (listener) => listen(heard.subscribe, () => listener(now.current())),
    onRoles: (listener) => listen(heard.onRoles, () => listener(now.roles())),
    subscribeMemberships: (listener) => listen(heard.subscribeMemberships, listener),
  }

  return {
    source,
    change: (to: readonly string[], by: keyof typeof heard) => {
      now = holding(to)
      act(() => {
        for (const listener of heard[by]) {
          listener()
        }
      })
    },
  }
}

/** The screen `x.y`, which stays in `idle` and reports with the reader of `source`. */
function Reporting(props: { readonly source: ReaderSource | undefined }) {
  useSettledReport('x.y', 'idle', useSettledReader(props.source), () => 'idle')

  return null
}

/** The window of an e2e run: frames the test paints, no animation, the helper and the binding. */
function bindWindow() {
  const frames: (() => void)[] = []
  const reports: SettledState[] = []

  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
    frames.push(() => callback(0))

    return frames.length
  })
  Object.assign(document, { getAnimations: () => [] })
  window.__perch = { ui: { anchors: () => ({ url: window.location.href, anchors: [] }) } }
  window[SETTLED_STATE] = (state) => {
    received.push(state)
    reports.push(state)
  }

  const paint = async () => {
    for (let frame = frames.shift(); frame !== undefined; frame = frames.shift()) {
      frame()
      await Promise.resolve()
    }

    await new Promise((resolve) => setTimeout(resolve, 0))
  }

  return { reports, paint }
}

describe('useSettledReport with useSettledReader', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    delete window.__perch
    delete window[SETTLED_STATE]
  })

  it("reports the state again when the member's role in the organisation changes", async () => {
    const { reports, paint } = bindWindow()
    const { source, change } = changing(['identity', 'admin'])

    render(createElement(Reporting, { source }))
    await paint()
    change(['identity', 'member'], 'subscribeMemberships')
    await paint()

    expect(reports.map(({ reader }) => reader?.organisationRoles)).toEqual([['admin'], ['member']])
  })

  it('reports the state again when the platform roles change', async () => {
    const { reports, paint } = bindWindow()
    const { source, change } = changing(['identity'])

    render(createElement(Reporting, { source }))
    await paint()
    change(['identity', 'operator'], 'onRoles')
    await paint()

    expect(reports.map(({ reader }) => reader?.roles)).toEqual([
      ['identity'],
      ['identity', 'operator'],
    ])
  })

  it('reports the state again without a reader once the member signs out', async () => {
    const { reports, paint } = bindWindow()
    const { source, change } = changing(['identity'])

    render(createElement(Reporting, { source }))
    await paint()
    change([GUEST], 'subscribe')
    await paint()

    expect(reports.map((report) => 'reader' in report)).toEqual([true, false])
  })

  it('reports a reader once a session arrives where there was none', async () => {
    const { reports, paint } = bindWindow()
    const { source } = changing(['identity'])
    const shown = render(createElement(Reporting, { source: undefined }))

    await paint()
    shown.rerender(createElement(Reporting, { source }))
    await paint()

    expect(reports.map(({ reader }) => reader?.id)).toEqual([undefined, ANN])
  })

  it('does not report again when a notification leaves the reader as it was', async () => {
    const { reports, paint } = bindWindow()
    const { source, change } = changing(['identity', 'admin'])

    render(createElement(Reporting, { source }))
    await paint()
    change(['identity', 'admin'], 'onRoles')
    change(['identity', 'admin'], 'subscribeMemberships')
    await paint()

    expect(reports).toHaveLength(1)
  })
})
