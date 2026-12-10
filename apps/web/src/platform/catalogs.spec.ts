import { describe, expect, it, vi } from 'vitest'

import { englishCatalog, loadSpanishCatalog } from './catalogs'

/** Whether the console's Spanish catalog was loaded. */
const loaded = vi.hoisted(() => ({ consoleEs: false }))

vi.mock('../features/console/presentation/i18n/console.es.json', (original) => {
  loaded.consoleEs = true

  return original()
})

/** The keys of `catalog` the console's catalogs hold. */
const consoleKeys = (catalog: Readonly<Record<string, string>>) =>
  Object.keys(catalog).filter((key) => key.startsWith('console.'))

describe("the application's catalogs", () => {
  it("hold no console text: the console's catalogs load with its pages", async () => {
    expect(consoleKeys(englishCatalog)).toEqual([])
    expect(consoleKeys(await loadSpanishCatalog())).toEqual([])
  })

  it('load no console code when Spanish is chosen', async () => {
    await loadSpanishCatalog()

    expect(loaded.consoleEs).toBe(false)
  })
})
