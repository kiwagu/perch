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
 * "10,5" is 10.5 in Spanish. Digits joined by a colon, a time or a ratio ("10:30", "16:9"), are no
 * number; digits joined by a dash or a slash are two, so a range ("10-35") is read as its bounds.
 */
function writtenNumbers(text: string, locale: Locale): { written: string; value: number }[] {
  const { group, decimal } = MARKS[locale]
  const groups = `[${group.replace(/[.\\\]^-]/g, '\\$&')}]`
  const decimals = `(?:\\${decimal}\\d+)?`
  const pattern = new RegExp(
    `(?:\\d+|#)(?::(?:\\d+|#))+|\\d{1,3}(?:${groups}\\d{3})+${decimals}(?!\\d)|\\d+${decimals}`,
    'g',
  )

  return [...text.matchAll(pattern)].flatMap(([written]) =>
    written.includes(':')
      ? []
      : [
          {
            written,
            value: Number(written.replace(new RegExp(groups, 'g'), '').replace(decimal, '.')),
          },
        ],
  )
}

/**
 * Every number a contract declares, with the names it declares it by: each numeric keyword of each
 * value (its lengths and bounds), each invariant's counts, and each window in each unit (90 seconds is
 * also 1.5 minutes; a share no text can write exactly, as 10 seconds is of a minute, never matches).
 */
function declaredNumbers(
  values: Records,
  invariants: Records,
): ReadonlyMap<number, readonly string[]> {
  const declared = new Map<number, string[]>()
  const add = (value: number, name: string): void => {
    declared.set(value, [...(declared.get(value) ?? []), name])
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

/**
 * Each text that writes a number the contract declares, with the names it is declared by. A
 * parameter is read as a mark (`#`) that is no number but still joins a time ("{hour}:30").
 */
function restated(catalog: Catalog, locale: Locale, declared = CONTRACT_NUMBERS): string[] {
  return Object.entries(catalog).flatMap(([key, text]) =>
    writtenNumbers(text.replace(/\{\w+\}/g, '#'), locale).flatMap(({ written, value }) => {
      const names = declared.get(value)

      return names === undefined
        ? []
        : [`${key}: "${text}" writes ${written}, which the contract declares (${names.join(', ')})`]
    }),
  )
}

/** The parameters a text names, `{name}` each. */
const parametersOf = (text: string): ReadonlySet<string> =>
  new Set(
    [...text.matchAll(/\{(\w+)\}/g)].flatMap(([, name]) => (name === undefined ? [] : [name])),
  )

/** The group of a plural form (`<group>.one`, `<group>.other` and the like), or none. */
const groupOf = (key: string): string | undefined =>
  /^(.+)\.(?:zero|one|two|few|many|other)$/.exec(key)?.[1]

/**
 * Each Spanish text that names other parameters than its English text, where a line that lost its
 * parameter in one language would go on saying the number it was written with. A plural form may
 * name any parameter of its English group, or the count it is chosen by, and leave any out: which
 * of them a contract-backed line must keep, its call site's view spec holds.
 */
function unmatchedParameters(english: Catalog, spanish: Catalog): string[] {
  return Object.entries(spanish).flatMap(([key, text]) => {
    const group = groupOf(key)
    const bases = Object.entries(english)
      .filter(([other]) =>
        group === undefined ? other === key : groupOf(other) === group || other === group,
      )
      .map(([, base]) => base)

    if (bases.length === 0) {
      return []
    }

    const wanted = new Set(bases.flatMap((base) => [...parametersOf(base)]))
    const named = parametersOf(text)
    const fits =
      group === undefined
        ? [...named].every((name) => wanted.has(name)) &&
          [...wanted].every((name) => named.has(name))
        : [...named].every((name) => wanted.has(name) || name === 'count')
    const list = (names: ReadonlySet<string>): string => [...names].sort().join(', ')

    return fits
      ? []
      : [`${key}: "${text}" names {${list(named)}}, its English text {${list(wanted)}}`]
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
    { text: { type: 'string', minLength: 10, maxLength: 2000 }, code: { maxLength: 30 } },
    {
      checks: { limit: 3, windowMs: 25_000 },
      sends: { windowMs: 90_000 },
      slow: { windowMs: 450_000 },
      mails: { windowMs: 2 * DAY },
    },
  )
  const keys = (lines: readonly string[]): string[] => lines.map((line) => line.split(':')[0] ?? '')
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

  it('reads a window in a fraction of a unit, as each language writes it', () => {
    expect(refused(['Try again in 1.5 minutes.', 'Try again in 0.125 hours.'], 'en')).toBe(2)
    expect(refused(['Vuelve a intentarlo en 1,5 minutos.'], 'es')).toBe(1)
  })

  it('reads a time or a ratio as no number, and a range as two', () => {
    expect(refused(['Maintenance starts at 10:30.', 'At 10:30:15, shown 16:9.'], 'en')).toBe(0)
    expect(refused(['Maintenance starts at {hour}:30.', 'At 10:{minute}.'], 'en')).toBe(0)
    expect(refused(['From 10-30 characters.', 'From 10/30.'], 'en')).toBe(4)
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

    expect(keys(unmatchedParameters(english, spanish))).toEqual(['lost', 'misspelt'])
  })

  it('lets a Spanish plural form name any parameter of its English forms or the count, and no other', () => {
    const english = {
      'match.one': 'One account matched',
      'match.other': '{count} accounts matched in {organisation}',
      'tally.one': 'One item',
      'tally.other': 'Several items',
      'item.other': '{count} items',
    }
    const spanish = {
      'match.one': 'Una cuenta coincidió',
      'match.other': '{count} cuentas coincidieron en {organisation}',
      'tally.one': 'Un elemento',
      'tally.other': '{count} elementos',
      'item.one': '{cuont} elemento',
      'item.other': '{count} elementos',
    }

    expect(keys(unmatchedParameters(english, spanish))).toEqual(['item.one'])
  })
})
