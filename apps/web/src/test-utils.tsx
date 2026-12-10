import { type RenderResult, render } from '@testing-library/react'
import type { ReactElement, ReactNode } from 'react'

import { FakeShapeRunner } from '@workspace/data/testing'
import { Container } from '@workspace/di'
import type { Catalog, Locale } from '@workspace/i18n'
import { type FieldFactsByAnchor, FieldFactsProvider } from '@workspace/ui/field-facts'

import { englishCatalog } from './platform/catalogs'
import { AppCatalogs } from './platform/i18n'
import { ServicesProvider } from './platform/services'

export interface RenderOptions {
  readonly locale?: Locale
  readonly es?: Catalog
  readonly runner?: FakeShapeRunner
  readonly container?: Container
  /** The facts the fields inside take, by anchor, as the app's provider gives them; none by default. */
  readonly facts?: FieldFactsByAnchor
}

/**
 * Renders a component with the application's providers: English text, in-memory ports. The
 * providers wrap the component, so `rerender` with new props keeps them.
 */
export function renderWithProviders(ui: ReactElement, options: RenderOptions = {}): RenderResult {
  const services = {
    container: options.container ?? new Container(),
    runner: options.runner ?? new FakeShapeRunner(),
  }
  const catalogs = { en: englishCatalog, ...(options.es ? { es: options.es } : {}) }
  const { facts } = options

  return render(ui, {
    wrapper: ({ children }: { readonly children: ReactNode }) => (
      <AppCatalogs locale={options.locale ?? 'en'} catalogs={catalogs}>
        <ServicesProvider services={services}>
          {facts === undefined ? (
            children
          ) : (
            <FieldFactsProvider facts={facts}>{children}</FieldFactsProvider>
          )}
        </ServicesProvider>
      </AppCatalogs>
    ),
  })
}
