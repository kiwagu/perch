/**
 * The report of a settled state, in development and e2e builds: once the page shows a state of a
 * screen's machine (React committed it, the browser painted it, and every animation of the page
 * that ends has ended), the screen, the state value and the page as the helper reads it then go
 * to the binding an e2e run exposes (`window.__perchSettledState`), which holds the page to what
 * the state renders. A state the machine leaves before then is not settled and goes unreported,
 * and without the binding nothing is read.
 */

import { useEffect, useRef } from 'react'
import type { StateValue } from 'xstate'

import {
  ANCHOR_ATTRIBUTES,
  type RenderedPage,
  ROW_ATTRIBUTE_PREFIX,
  SETTLED_STATE,
  type SettledState,
  type SettledValue,
} from '@workspace/ui-contract/anchors'

import type { SettledReader } from './settled-reader'
import { renderedAnchors, renderedRows } from './ui-contract'

/** XState's state value as a report carries it: a region that is in no state is left out. */
export function settledValueOf(value: StateValue): SettledValue {
  if (typeof value === 'string') {
    return value
  }

  return Object.fromEntries(
    Object.entries(value).flatMap(([name, of]) =>
      of === undefined ? [] : [[name, settledValueOf(of)]],
    ),
  )
}

/** What a report reads of an animation of the page. */
export interface PageAnimation {
  readonly playState: AnimationPlayState
  readonly effect: { getComputedTiming(): { readonly endTime?: CSSNumberish } } | null
  readonly finished: Promise<unknown>
}

/** The page a report reads, as the browser's window gives it (`pageOf`). */
export interface SettlingPage {
  /** Runs `callback` before the browser paints the next frame. */
  readonly frame: (callback: () => void) => void
  readonly animations: () => readonly PageAnimation[]
  readonly read: () => RenderedPage
  /** The rows on the page, as one text that changes when they do (`renderedRows`). */
  readonly rows: () => string
  /** Calls `onChange` when the rows on the page may have changed, until the returned stop runs. */
  readonly watch: (onChange: () => void) => () => void
  /** The binding an e2e run exposes, when it does. */
  readonly report: ((state: SettledState) => unknown) | undefined
}

/** Whether a change of the page may change its rows: an element added or removed, or an anchor's, id's or row fact's attribute. */
const touchesRows = (record: MutationRecord): boolean =>
  record.type === 'childList' ||
  record.attributeName === ANCHOR_ATTRIBUTES.anchor ||
  record.attributeName === ANCHOR_ATTRIBUTES.id ||
  (record.attributeName?.startsWith(ROW_ATTRIBUTE_PREFIX) ?? false)

/** The page of `window`. */
export const pageOf = (window: Window): SettlingPage => ({
  frame: (callback) => window.requestAnimationFrame(() => callback()),
  animations: () => window.document.getAnimations(),
  read: () => renderedAnchors(window.document, window.location),
  rows: () => renderedRows(window.document),
  watch: (onChange) => {
    const observer = new MutationObserver((records) => {
      if (records.some(touchesRows)) {
        onChange()
      }
    })

    observer.observe(window.document, { subtree: true, childList: true, attributes: true })

    return () => observer.disconnect()
  },
  report: window[SETTLED_STATE],
})

/** Resolves once the browser has painted what React committed: after the next frame's. */
const painted = (page: SettlingPage): Promise<void> =>
  new Promise((resolve) => {
    page.frame(() => page.frame(() => resolve()))
  })

/** The animations of the page that end and still run; an endless one (a spinner) never settles. */
const running = (page: SettlingPage): PageAnimation[] =>
  page
    .animations()
    .filter(
      (animation) =>
        animation.playState === 'running' &&
        animation.effect?.getComputedTiming().endTime !== Infinity,
    )

/** Resolves once no animation that ends runs, one that another started included. */
async function animationsEnded(page: SettlingPage): Promise<void> {
  for (let now = running(page); now.length > 0; now = running(page)) {
    // A cancelled animation rejects its `finished`: it has ended all the same.
    await Promise.all(now.map((animation) => animation.finished.catch(() => undefined)))
  }
}

/**
 * What a report needs: the screen, the state value it shows, whether the machine stays in it, and
 * who reads the page, when somebody is signed in.
 */
export interface Settling {
  readonly screen: string
  readonly value: SettledValue
  /** Whether the machine is still in `value`, read once the page has settled. */
  readonly stays: () => boolean
  readonly reader?: SettledReader
}

/**
 * Reports `settling` to the binding of `page` once the page has settled, and again each time the
 * page settles with other rows while the machine stays in the state, unless the machine has left
 * it by then or the returned stop ran first; does nothing without the binding.
 */
export function reportSettled(page: SettlingPage, settling: Settling): () => void {
  const { report } = page
  let stopped = false
  let unwatch = (): void => {}

  if (report !== undefined) {
    // The rows the last report read, whether a pass is settling, and whether a change came since it began.
    let sent: string | undefined
    let passing = false
    let changedSince = false

    const send = (): void => {
      const state = {
        screen: settling.screen,
        value: settling.value,
        page: page.read(),
        ...(settling.reader === undefined ? {} : { reader: settling.reader }),
      }

      sent = page.rows()
      // A page that moves on while the run takes the report drops its answer, which says nothing.
      void Promise.resolve(report(state)).catch(() => undefined)
    }
    const settles = async (): Promise<boolean> => {
      await painted(page)
      await animationsEnded(page)

      return !stopped && settling.stays()
    }
    // One pass at a time; a change while one settles asks for one more, which reads the rows then.
    // The pass ends in the same step as its last look at `changedSince`, so no change falls between.
    const again = async (): Promise<void> => {
      try {
        while (changedSince) {
          changedSince = false

          if (!(await settles())) {
            break
          }

          if (page.rows() !== sent) {
            send()
          }
        }
      } finally {
        passing = false
      }
    }
    const changed = (): void => {
      changedSince = true

      if (!passing) {
        passing = true
        void again()
      }
    }

    void settles().then((stays) => {
      if (stays) {
        send()
        unwatch = page.watch(changed)
      }
    })
  }

  return () => {
    stopped = true
    unwatch()
  }
}

/**
 * In development and e2e builds (those that install the page helper), reports each state of
 * `screen`'s machine the page settles in, and the state again when its reader changes: `value` is
 * the state the page renders now, `reader` who reads the page (`useSettledReader`), none while
 * nobody is signed in, and `current` reads the machine's state when it settles.
 */
export function useSettledReport(
  screen: string,
  value: StateValue,
  reader: SettledReader | undefined,
  current: () => StateValue,
): void {
  const settled = settledValueOf(value)
  // A new object on every render: the state it names is what starts a report, and the effect
  // reads the value and the machine of the render that committed it.
  const key = JSON.stringify(settled)
  const readerKey = JSON.stringify(reader ?? null)
  const latest = useRef({ settled, current, reader })

  latest.current = { settled, current, reader }

  useEffect(() => {
    // Only the builds that install the page helper report: development and e2e ones (main.tsx).
    if (window.__perch?.ui === undefined) {
      return undefined
    }

    const { settled: shown, current: read, reader: reading } = latest.current

    return reportSettled(pageOf(window), {
      screen,
      value: shown,
      stays: () => JSON.stringify(settledValueOf(read())) === key,
      ...(reading === undefined ? {} : { reader: reading }),
    })
  }, [screen, key, readerKey])
}
