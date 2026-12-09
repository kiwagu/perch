/**
 * What a page reports of a settled state (`SettledState`), as a schema, so the e2e harness parses
 * a report with the engine's own: the screen, its state value, each anchor of its page with what
 * the settled check reads (its state, code, `data-id` and `data-value`, an item's row facts, the
 * item an anchor sits in) and the reader.
 */

import { z } from '@workspace/zod'

import type { RenderedAnchor, SettledState, SettledValue } from './page-helper'

/** XState's state value as the app reports it: a state of the root, or one per region. */
const valueSchema: z.ZodType<SettledValue> = z.lazy(() =>
  z.union([z.string(), z.record(z.string(), valueSchema)]),
)

const renderedAnchorSchema: z.ZodType<RenderedAnchor> = z.object({
  anchor: z.string(),
  kind: z.string(),
  state: z.string().exactOptional(),
  code: z.string().exactOptional(),
  dataId: z.string().exactOptional(),
  dataValue: z.string().exactOptional(),
  row: z.record(z.string(), z.string()).exactOptional(),
  entry: z.object({ anchor: z.string(), id: z.string() }).exactOptional(),
  visible: z.boolean(),
})

export const settledStateSchema: z.ZodType<SettledState> = z.object({
  screen: z.string(),
  value: valueSchema,
  page: z.object({ url: z.string(), anchors: z.array(renderedAnchorSchema) }),
  reader: z
    .object({
      id: z.string(),
      roles: z.array(z.string()),
      organisationRoles: z.array(z.string()),
    })
    .exactOptional(),
})
