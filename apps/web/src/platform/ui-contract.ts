/**
 * The page helper of development and e2e builds: `window.__perch.ui.anchors()` lists the
 * anchors the page renders now (every `data-testid`, in document order) with the attributes a
 * test or an agent reads, so what exists on a page is visible without reading code.
 */

import {
  ANCHOR_ATTRIBUTES,
  ENTRY_KINDS,
  kindOf,
  type RenderedAnchor,
  type RenderedPage,
  ROW_ATTRIBUTE_PREFIX,
} from '@workspace/ui-contract/anchors'

export type { RenderedAnchor, RenderedPage }

/** Hidden by the `hidden` attribute, `display: none` or `visibility: hidden` up the tree. */
function isVisible(element: Element): boolean {
  const view = element.ownerDocument.defaultView

  for (let at: Element | null = element; at !== null; at = at.parentElement) {
    const style = view?.getComputedStyle(at)

    if (at.hasAttribute('hidden') || style?.display === 'none') {
      return false
    }

    if (at === element && style?.visibility === 'hidden') {
      return false
    }
  }

  return true
}

/** An item's row facts, every `data-row-<field>` attribute by its field; none when it has none. */
export function rowOf(element: Element): Readonly<Record<string, string>> | undefined {
  const facts = element
    .getAttributeNames()
    .filter((name) => name.startsWith(ROW_ATTRIBUTE_PREFIX))
    .map((name): [string, string] => [
      name.slice(ROW_ATTRIBUTE_PREFIX.length),
      element.getAttribute(name) ?? '',
    ])

  return facts.length === 0 ? undefined : Object.fromEntries(facts)
}

/** The item an element sits in: the nearest element around it, never itself, with an anchor and a `data-id`. */
export function itemAround(element: Element): { anchor: string; id: string } | undefined {
  const item =
    element.parentElement?.closest(`[${ANCHOR_ATTRIBUTES.anchor}][${ANCHOR_ATTRIBUTES.id}]`) ?? null

  return item === null
    ? undefined
    : {
        anchor: item.getAttribute(ANCHOR_ATTRIBUTES.anchor) ?? '',
        id: item.getAttribute(ANCHOR_ATTRIBUTES.id) ?? '',
      }
}

function renderedAnchor(element: Element, anchor: string): RenderedAnchor {
  const state = element.getAttribute(ANCHOR_ATTRIBUTES.state)
  const code = element.getAttribute(ANCHOR_ATTRIBUTES.code)
  const dataId = element.getAttribute(ANCHOR_ATTRIBUTES.id)
  const dataValue = element.getAttribute(ANCHOR_ATTRIBUTES.value)
  const row = rowOf(element)
  const entry = itemAround(element)

  return {
    anchor,
    kind: kindOf(anchor),
    ...(state === null ? {} : { state }),
    ...(code === null ? {} : { code }),
    ...(dataId === null ? {} : { dataId }),
    ...(dataValue === null ? {} : { dataValue }),
    ...(row === undefined ? {} : { row }),
    ...(entry === undefined ? {} : { entry }),
    visible: isVisible(element),
  }
}

export function renderedAnchors(
  document: Document,
  location: Pick<Location, 'href'>,
): RenderedPage {
  const elements = document.querySelectorAll(`[${ANCHOR_ATTRIBUTES.anchor}]`)

  return {
    url: location.href,
    anchors: Array.from(elements, (element) =>
      renderedAnchor(element, element.getAttribute(ANCHOR_ATTRIBUTES.anchor) ?? ''),
    ),
  }
}

/**
 * The rows on the page, as one text that stays the same while they do: each anchored element that
 * is an entry (`item`, `row`), carries a `data-id` or carries row facts, by its anchor, its
 * `data-id` and its facts, in document order. An entry that comes or goes, or a fact that changes,
 * changes it; anything else on the page does not.
 */
export function renderedRows(document: Document): string {
  const rows = Array.from(document.querySelectorAll(`[${ANCHOR_ATTRIBUTES.anchor}]`)).flatMap(
    (element) => {
      const anchor = element.getAttribute(ANCHOR_ATTRIBUTES.anchor) ?? ''
      const dataId = element.getAttribute(ANCHOR_ATTRIBUTES.id)
      const row = rowOf(element)

      return ENTRY_KINDS.has(kindOf(anchor)) || dataId !== null || row !== undefined
        ? [[anchor, dataId ?? '', row ?? {}]]
        : []
    },
  )

  return JSON.stringify(rows)
}

/** Installs `window.__perch.ui`; each call of `anchors()` reads the page as it is then. */
export function installUiHelper(window: Window): void {
  window.__perch = {
    ...window.__perch,
    ui: { anchors: () => renderedAnchors(window.document, window.location) },
  }
}
