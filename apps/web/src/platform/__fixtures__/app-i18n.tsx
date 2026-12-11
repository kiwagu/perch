/**
 * A page under the application's own language provider (`AppI18n`, as `main.tsx` renders it), for
 * the specs of a part that brings its own catalogs: the application's English catalog, its Spanish
 * catalog loaded only when the test lets it, a control that chooses a language as the settings
 * do, and a text of the application's own shown beside the page.
 */

import { act, fireEvent, render, screen } from '@testing-library/react'
import type { ReactElement } from 'react'

import { type Catalog, useT } from '@workspace/i18n'

import { englishCatalog, loadSpanishCatalog } from '../catalogs'
import { AppI18n, useSetLocale } from '../i18n'
import { ServicesProvider, type ServicesView } from '../services'

/** A text of the application's own catalog, which no part brings, as the language shown has it. */
function AppText() {
  const t = useT()

  return <p data-testid="app-text">{t('app.shell.starting')}</p>
}

/** The settings' choice of a language. */
function Choose() {
  const setLocale = useSetLocale()

  return (
    <button type="button" data-testid="choose-es" onClick={() => setLocale('es')}>
      es
    </button>
  )
}

/** `ui` over `services` under `AppI18n`, English first. */
export function underAppI18n(ui: ReactElement, services: ServicesView) {
  let resolve: (catalog: Catalog) => void = () => {}
  const spanish = new Promise<Catalog>((settle) => {
    resolve = settle
  })

  render(
    <AppI18n initial="en" en={englishCatalog} loadEs={() => spanish}>
      <ServicesProvider services={services}>
        {ui}
        <AppText />
        <Choose />
      </ServicesProvider>
    </AppI18n>,
  )

  return {
    /** Chooses Spanish, as the settings do. */
    chooseSpanish: () => fireEvent.click(screen.getByTestId('choose-es')),
    /** Lets the application's Spanish catalog load. */
    loadSpanish: () =>
      act(async () => {
        resolve(await loadSpanishCatalog())
        await spanish
      }),
    /** The application's text as shown. */
    appText: () => screen.getByTestId('app-text').textContent,
  }
}
