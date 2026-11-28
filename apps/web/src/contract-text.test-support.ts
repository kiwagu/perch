import { expect } from 'vitest'

import type { Catalog, Locale } from '@workspace/i18n'

/** The contract's values a text takes, by the name of the parameter each fills. */
export type TextValues = Readonly<Record<string, number>>

/**
 * A catalog text as a view renders it with the contract's values, each filling the parameter of its
 * name, in the language asked (English unless said). The key's text must name a parameter for every
 * value in English and in Spanish alike: written with the number by hand, either would go on saying
 * that number once the contract's value changes.
 */
export function textWithValues(
  catalogs: Readonly<Record<Locale, Catalog>>,
  key: string,
  values: TextValues,
  locale: Locale = 'en',
): string {
  for (const [language, catalog] of Object.entries(catalogs)) {
    for (const name of Object.keys(values)) {
      expect(
        catalog[key],
        `the ${language} text of ${key} takes {${name}} from the contract`,
      ).toContain(`{${name}}`)
    }
  }

  return Object.entries(values).reduce(
    (filled, [name, value]) => filled.split(`{${name}}`).join(String(value)),
    catalogs[locale][key] ?? key,
  )
}
