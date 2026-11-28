import { describe, expect, it } from 'vitest'

import type { Catalog, Locale } from '@workspace/i18n'
import { CONTRACT_INVARIANTS, CONTRACT_VALUES } from '@workspace/kernel'

import { englishCatalog, loadSpanishCatalog } from './catalogs'

type Records = Readonly<Record<string, Readonly<Record<string, unknown>>>>

/** The units a text may give a window in, by the milliseconds each holds. */
const UNITS = [
  ['seconds', 1000],
  ['minutes', 60_000],
  ['hours', 3_600_000],
  ['days', 86_400_000],
] as const

/** The spaces that may group a number's thousands in either language: plain, no-break, thin, narrow. */
const SPACES = String.fromCodePoint(0x20, 0xa0, 0x2009, 0x202f)

/** How each language writes a number: what may group its thousands, and what comes before its decimals. */
const MARKS: Readonly<Record<Locale, { readonly group: string; readonly decimal: string }>> = {
  en: { group: `,${SPACES}`, decimal: '.' },
  es: { group: `.${SPACES}`, decimal: ',' },
}

/**
 * Each number a text writes, read whole as its language writes it: "2,000" is 2000 in English and
 * "10,5" is 10.5 in Spanish.
 */
function writtenNumbers(text: string, locale: Locale): { written: string; value: number }[] {
  const { group, decimal } = MARKS[locale]
  const groups = `[${group.replace(/[.\\\]^-]/g, '\\$&')}]`
  const decimals = `(?:\\${decimal}\\d+)?`
  const pattern = new RegExp(`\\d{1,3}(?:${groups}\\d{3})+${decimals}(?!\\d)|\\d+${decimals}`, 'g')

  return [...text.matchAll(pattern)].map(([written]) => ({
    written,
    value: Number(written.replace(new RegExp(groups, 'g'), '').replace(decimal, '.')),
  }))
}

/**
 * Every whole number a contract declares, with the names it declares it by: each numeric keyword of
 * each value (its lengths and bounds), each invariant's counts, and each window in each unit it is a
 * whole number of.
 */
function declaredNumbers(
  values: Records,
  invariants: Records,
): ReadonlyMap<number, readonly string[]> {
  const declared = new Map<number, string[]>()
  const add = (value: number, name: string): void => {
    if (Number.isInteger(value)) {
      declared.set(value, [...(declared.get(value) ?? []), name])
    }
  }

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

/** The numbers this app's contract declares. */
const CONTRACT_NUMBERS = declaredNumbers(CONTRACT_VALUES, CONTRACT_INVARIANTS)

/** Each text that writes a number the contract declares, with the names it is declared by. */
function restated(catalog: Catalog, locale: Locale, declared = CONTRACT_NUMBERS): string[] {
  return Object.entries(catalog).flatMap(([key, text]) =>
    writtenNumbers(text.replace(/\{\w+\}/g, ''), locale).flatMap(({ written, value }) => {
      const names = declared.get(value)

      return names === undefined
        ? []
        : [`${key}: "${text}" writes ${written}, which the contract declares (${names.join(', ')})`]
    }),
  )
}

/** The parameters a text names, `{name}` each, in order. */
const parametersOf = (text: string): string =>
  [...new Set(Array.from(text.matchAll(/\{(\w+)\}/g), ([, name]) => name))].sort().join(', ')

/**
 * Each Spanish text that names other parameters than its English text: a line that lost its
 * parameter in one language would go on saying the number it was written with.
 */
function unmatchedParameters(english: Catalog, spanish: Catalog): string[] {
  return Object.entries(spanish).flatMap(([key, text]) => {
    const base = english[key]

    if (base === undefined || parametersOf(base) === parametersOf(text)) {
      return []
    }

    return [
      `${key}: "${text}" names {${parametersOf(text)}}, its English text "${base}" names {${parametersOf(base)}}`,
    ]
  })
}

/**
 * A text the app shows names a number the contract declares by a parameter that the code fills
 * from the contract (`CONTRACT_VALUES`, `CONTRACT_INVARIANTS`), never by hand, so a change of the
 * number in the contract changes no text.
 */
describe("the app's texts", () => {
  it('write no number the contract declares, in English', () => {
    expect(restated(englishCatalog, 'en')).toEqual([])
  })

  it('write no number the contract declares, in Spanish', async () => {
    expect(restated(await loadSpanishCatalog(), 'es')).toEqual([])
  })

  it('name the same parameters in Spanish as in English', async () => {
    expect(unmatchedParameters(englishCatalog, await loadSpanishCatalog())).toEqual([])
  })
})

describe('the check of the texts', () => {
  const DAY = 86_400_000
  const declared = declaredNumbers(
    { text: { type: 'string', minLength: 10, maxLength: 2000 } },
    { checks: { limit: 3, windowMs: 25_000 }, mails: { windowMs: 2 * DAY } },
  )
  const refused = (texts: readonly string[], locale: Locale): number =>
    restated(Object.fromEntries(texts.map((text, at) => [`sample.${at}`, text])), locale, declared)
      .length

  it('reads a number with its thousands grouped as each language groups them', () => {
    expect(refused(['At most 2,000.', 'At most 2 000.', 'At most 2\u00a0000.'], 'en')).toBe(3)
    expect(
      refused(['Como máximo 2.000.', 'Como máximo 2 000.', 'Como máximo 2\u202f000.'], 'es'),
    ).toBe(3)
  })

  it('leaves alone a number with decimals, as each language writes them', () => {
    expect(refused(['It took 10.5 seconds.'], 'en')).toBe(0)
    expect(refused(['Tardó 10,5 segundos.'], 'es')).toBe(0)
  })

  it('reads a window in whole seconds, minutes, hours and days', () => {
    expect(
      refused(['Wait 25 seconds.', 'Wait 2 days.', 'Wait 48 hours.', 'Wait 2880 minutes.'], 'en'),
    ).toBe(4)
  })

  it('finds a Spanish text that lost or misspelt a parameter of its English text', () => {
    const english = {
      lost: 'At most {maxLength}.',
      misspelt: 'From {from} to {to}.',
      kept: 'In {when}.',
    }
    const spanish = {
      lost: 'Como máximo 80.',
      misspelt: 'De {from} a {hasta}.',
      kept: 'En {when}.',
    }

    expect(unmatchedParameters(english, spanish).map((line) => line.split(':')[0])).toEqual([
      'lost',
      'misspelt',
    ])
  })
})
