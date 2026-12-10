import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { type Contract, loadContract } from '@workspace/ui-contract'
import { z } from '@workspace/zod'

import { expectedFacets, inputFacets } from './input-facets'

const ROOT = join(import.meta.dirname, '../../../..')

/** The repository's contract, read anew so a test may edit it. */
function contractNow(): Contract {
  const { contract, problems } = loadContract(ROOT)

  if (contract === undefined) {
    throw new Error(`the contract does not load: ${JSON.stringify(problems)}`)
  }

  return contract
}

describe('inputFacets', () => {
  it('shows the longest of a trimmed text, which zod trims before it measures', () => {
    expect(inputFacets(z.object({ reason: z.string().trim().max(500) }))).toEqual({
      reason: { required: true, maxLength: 500 },
    })
  })

  it('takes a param with a default, or an optional one, as one a call may leave out', () => {
    expect(
      inputFacets(z.object({ q: z.string().max(254).default(''), r: z.string().optional() })),
    ).toEqual({ q: { required: false, maxLength: 254 }, r: { required: false } })
  })

  it('shows the literal values a param takes', () => {
    expect(inputFacets(z.object({ size: z.literal([10, 25, 50]) }))).toEqual({
      size: { required: true, values: [10, 25, 50] },
    })
  })

  it('shows the bounds of a whole number', () => {
    expect(
      inputFacets(z.object({ page: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER) })),
    ).toEqual({
      page: { required: true, integer: true, minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
    })
  })
})

describe('expectedFacets', () => {
  it("reads an action's params: an optional one, a paged one, a value's bounds, one with codes of its own", () => {
    const contract = contractNow()

    expect(expectedFacets('accounts.list', contract)).toMatchObject({
      q: { required: false },
      page: { required: true, integer: true, minimum: 1 },
      size: { required: true, values: [10, 25, 50] },
    })
    expect(expectedFacets('accounts.rename', contract)).toEqual({
      id: { required: true, minLength: 1, maxLength: 64 },
      name: { required: true },
    })
  })

  it('refuses a size that declares a bound of its own, a form the entry does not take', () => {
    const contract = contractNow()
    const list =
      contract.screens.platform.actions['accounts.list'] ?? expect.unreachable('accounts.list')
    const size = list.params?.['size'] ?? expect.unreachable('the size')

    Object.assign(size, { maximum: 50 })

    expect(() => expectedFacets('accounts.list', contract)).toThrow(
      "accounts.list's size declares a bound: a form the entry does not take",
    )
  })
})
