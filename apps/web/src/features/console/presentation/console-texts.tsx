import type { ReactNode } from 'react'

import { WithCatalogs } from '../../../platform/i18n'

import consoleEn from './i18n/console.en.json'
import consoleEs from './i18n/console.es.json'

/**
 * The console's texts in both languages, loaded with its pages: no other device's first frame or
 * Spanish catalog carries them.
 */
export function ConsoleTexts({ children }: { readonly children: ReactNode }) {
  return (
    <WithCatalogs en={consoleEn} es={consoleEs}>
      {children}
    </WithCatalogs>
  )
}
