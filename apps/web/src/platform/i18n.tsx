import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from 'react'

import { type Catalog, I18nProvider, type Locale } from '@workspace/i18n'
import { ExceptionBase } from '@workspace/kernel'

const SetLocaleContext = createContext<(locale: Locale) => void>(() => {})

/** The catalogs of the application: English always, Spanish once loaded. */
export interface AppCatalogSet {
  readonly en: Catalog
  readonly es?: Catalog
}

/** The language the application shows, and its catalogs as they are loaded so far. */
interface CatalogsValue {
  readonly locale: Locale
  readonly catalogs: AppCatalogSet
}

const CatalogsContext = createContext<CatalogsValue | undefined>(undefined)

/** A part that brings its own catalogs rendered where the application's catalogs are not given. */
class CatalogsContextException extends ExceptionBase {
  readonly code = 'web:NO_CATALOGS'
}

export interface AppCatalogsProps {
  readonly locale: Locale
  readonly catalogs: AppCatalogSet
  readonly children: ReactNode
}

/**
 * The application's language and catalogs, given to its texts (`I18nProvider`) and to the parts
 * that bring catalogs of their own (`WithCatalogs`).
 */
export function AppCatalogs({ locale, catalogs, children }: AppCatalogsProps) {
  const value = useMemo(() => ({ locale, catalogs }), [locale, catalogs])

  return (
    <CatalogsContext.Provider value={value}>
      <I18nProvider locale={locale} catalogs={catalogs}>
        {children}
      </I18nProvider>
    </CatalogsContext.Provider>
  )
}

export interface AppI18nProps {
  readonly initial: Locale
  /** The complete English catalog, bundled with the application. */
  readonly en: Catalog
  /** Loads the Spanish catalog the first time Spanish is chosen. */
  readonly loadEs: () => Promise<Catalog>
  readonly children: ReactNode
}

/** The language of the application: chosen by the user, Spanish loaded on demand, English as fallback. */
export function AppI18n(props: AppI18nProps) {
  const [locale, setLocale] = useState<Locale>(props.initial)
  const [es, setEs] = useState<Catalog | undefined>(undefined)
  const { loadEs } = props

  useEffect(() => {
    document.documentElement.lang = locale

    if (locale === 'es' && !es) {
      void loadEs().then(setEs)
    }
  }, [locale, es, loadEs])

  const catalogs = useMemo(() => ({ en: props.en, ...(es ? { es } : {}) }), [props.en, es])

  return (
    <SetLocaleContext.Provider value={setLocale}>
      <AppCatalogs locale={locale} catalogs={catalogs}>
        {props.children}
      </AppCatalogs>
    </SetLocaleContext.Provider>
  )
}

export const useSetLocale = (): ((locale: Locale) => void) => useContext(SetLocaleContext)

export interface WithCatalogsProps {
  readonly en: Catalog
  readonly es: Catalog
  readonly children: ReactNode
}

/**
 * The texts of a part that brings its own catalogs, loaded with its code: in the language the
 * application shows, its own Spanish as soon as Spanish is chosen and the application's once that
 * loaded, English for a text a catalog lacks. It renders only under the application's catalogs
 * (`AppI18n`, or `AppCatalogs`), never with English alone in silence.
 */
export function WithCatalogs({ en, es, children }: WithCatalogsProps) {
  const app = useContext(CatalogsContext)

  if (app === undefined) {
    throw new CatalogsContextException(
      'WithCatalogs renders under the catalogs of the application (AppI18n or AppCatalogs)',
    )
  }

  const catalogs = useMemo(
    () => ({ en: { ...app.catalogs.en, ...en }, es: { ...(app.catalogs.es ?? {}), ...es } }),
    [app.catalogs, en, es],
  )

  return (
    <I18nProvider locale={app.locale} catalogs={catalogs}>
      {children}
    </I18nProvider>
  )
}
