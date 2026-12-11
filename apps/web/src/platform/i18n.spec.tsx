// @vitest-environment jsdom
/**
 * A part of the application that brings its own catalogs (`WithCatalogs`) speaks the language the
 * application shows, under the application's own provider (`AppI18n`): its own texts in Spanish as
 * soon as Spanish is chosen, the application's once its Spanish catalog has loaded, English for any
 * text either lacks, and the key itself for a text neither has; and it follows a change of the
 * language while it is shown.
 */

import { act, fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { type Catalog, useT } from '@workspace/i18n'

import { AppI18n, useSetLocale, WithCatalogs } from './i18n'

/** The application's English catalog. */
const APP_EN: Catalog = { 'app.title': 'Perch' }

/** The application's Spanish catalog, once loaded. */
const APP_ES: Catalog = { 'app.title': 'Percha' }

/** The part's own catalogs: one text it has in Spanish, one it has in English alone. */
const PART_EN: Catalog = { 'part.title': 'Accounts', 'part.only': 'Only in English' }
const PART_ES: Catalog = { 'part.title': 'Cuentas' }

/** The texts the probe shows, read through the translator the part's provider gives. */
function Probe() {
  const t = useT() as (key: string) => string

  return (
    <p data-testid="probe">
      {[t('part.title'), t('app.title'), t('part.only'), t('neither.text')].join(' | ')}
    </p>
  )
}

/** A control that chooses a language, as the settings do. */
function Choose() {
  const setLocale = useSetLocale()

  return (
    <>
      <button type="button" onClick={() => setLocale('es')}>
        es
      </button>
      <button type="button" onClick={() => setLocale('en')}>
        en
      </button>
    </>
  )
}

/** The application with the part shown, its Spanish loaded when the test lets it. */
function opened() {
  let loaded: (catalog: Catalog) => void = () => {}
  const spanish = new Promise<Catalog>((resolve) => {
    loaded = resolve
  })

  render(
    <AppI18n initial="en" en={APP_EN} loadEs={() => spanish}>
      <WithCatalogs en={PART_EN} es={PART_ES}>
        <Probe />
      </WithCatalogs>
      <Choose />
    </AppI18n>,
  )

  return { loaded }
}

const shown = () => screen.getByTestId('probe').textContent

describe('WithCatalogs', () => {
  it("shows its texts and the application's in English, a text neither has as its key", () => {
    opened()

    expect(shown()).toBe('Accounts | Perch | Only in English | neither.text')
  })

  it("shows its texts in Spanish at once and the application's once their catalog loaded, following the language while shown", async () => {
    const { loaded } = opened()

    fireEvent.click(screen.getByRole('button', { name: 'es' }))

    expect(shown()).toBe('Cuentas | Perch | Only in English | neither.text')

    await act(async () => {
      loaded(APP_ES)
      await Promise.resolve()
    })

    expect(shown()).toBe('Cuentas | Percha | Only in English | neither.text')

    fireEvent.click(screen.getByRole('button', { name: 'en' }))

    expect(shown()).toBe('Accounts | Perch | Only in English | neither.text')
  })

  it('refuses to render with no application catalogs above it', () => {
    expect(() =>
      render(
        <WithCatalogs en={PART_EN} es={PART_ES}>
          <Probe />
        </WithCatalogs>,
      ),
    ).toThrow('the catalogs of the application')
  })
})
