import { describe, expect, it } from 'vitest'

import type { Catalog } from '@workspace/i18n'
import { CONTRACT_INVARIANTS, CONTRACT_VALUES } from '@workspace/kernel'

import { englishCatalog, loadSpanishCatalog } from './catalogs'

type Numbers = Readonly<Record<string, unknown>>

/** The units a text may give a window in, by the milliseconds each holds. */
const UNITS = [
  ['minutes', 60_000],
  ['hours', 3_600_000],
] as const

/** A whole number as a text writes it: its digits, their thousands grouped or not ("2000", "2,000", "2.000"). */
const WRITTEN_NUMBER = /\d{1,3}(?:[,.  ]\d{3})+(?!\d)|\d+/g

/**
 * Every whole number the contract declares, with the names it declares it by: each numeric keyword of
 * each value (its lengths and bounds), each invariant's counts, and each window in whole minutes and
 * whole hours.
 */
function declaredNumbers(): ReadonlyMap<number, readonly string[]> {
  const declared = new Map<number, string[]>()
  const add = (value: number, name: string): void => {
    if (Number.isInteger(value)) {
      declared.set(value, [...(declared.get(value) ?? []), name])
    }
  }
  const values: Readonly<Record<string, Numbers>> = CONTRACT_VALUES
  const invariants: Readonly<Record<string, Numbers>> = CONTRACT_INVARIANTS

  for (const [name, keywords] of Object.entries(values)) {
    for (const [keyword, value] of Object.entries(keywords)) {
      if (typeof value === 'number') {
        add(value, `${name}.${keyword}`)
      }
    }
  }

  for (const [name, numbers] of Object.entries(invariants)) {
    for (const [key, value] of Object.entries(numbers)) {
      if (typeof value !== 'number') {
        continue
      }

      if (key.endsWith('Ms')) {
        for (const [unit, milliseconds] of UNITS) {
          add(value / milliseconds, `${name}.${key} in ${unit}`)
        }
      } else {
        add(value, `${name}.${key}`)
      }
    }
  }

  return declared
}

/** Each text that writes a number the contract declares, with the names it is declared by. */
function restated(catalog: Catalog): string[] {
  const declared = declaredNumbers()

  return Object.entries(catalog).flatMap(([key, text]) =>
    [...text.replace(/\{\w+\}/g, '').matchAll(WRITTEN_NUMBER)].flatMap(([written]) => {
      const names = declared.get(Number(written.replace(/\D/g, '')))

      return names === undefined
        ? []
        : [`${key}: "${text}" writes ${written}, which the contract declares (${names.join(', ')})`]
    }),
  )
}

/**
 * A text the app shows names a number the contract declares by a parameter that the code fills
 * from the contract (`CONTRACT_VALUES`, `CONTRACT_INVARIANTS`), never by hand, so a change of the
 * number in the contract changes no text.
 */
describe("the app's texts", () => {
  it('write no number the contract declares, in English', () => {
    expect(restated(englishCatalog)).toEqual([])
  })

  it('write no number the contract declares, in Spanish', async () => {
    expect(restated(await loadSpanishCatalog())).toEqual([])
  })
})
