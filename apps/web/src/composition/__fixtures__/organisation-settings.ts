import type { Command, Shape } from '@workspace/data'

import createSettingsText from './create-organisation-settings.surql'
import setLocaleText from './set-organisation-locale.surql'
import settingsText from './settings.surql'

export interface SettingsRow {
  readonly id: string
  readonly locale?: string
}

/** The settings row of the organisation whose key is `key`: `ost_<key>`. */
export const settingsIdOf = (key: string): string => `ost_${key}`

const id = { name: 'id', type: 'record<organisation_settings>' } as const

/**
 * Creates a settings row in the tenant region of the current organisation, with a language.
 * Only an admin of the organisation may, so a spec writing it names an admin's membership.
 */
export const createSettings: Command<{ id: string; locale: string }> = {
  id: 'fixture.createOrganisationSettings',
  kind: 'command',
  text: createSettingsText,
  params: [id, { name: 'locale', type: 'string' }],
  tables: ['organisation_settings'],
  region: 'tenant',
  ops: [{ op: 'create', record: 'id', fields: { locale: { param: 'locale' } } }],
}

/** Sets the language of a settings row of the current organisation. */
export const setLocale: Command<{ id: string; locale: string }> = {
  id: 'fixture.setOrganisationLocale',
  kind: 'command',
  text: setLocaleText,
  params: [id, { name: 'locale', type: 'string' }],
  tables: ['organisation_settings'],
  region: 'tenant',
  ops: [{ op: 'set', record: 'id', field: 'locale', value: { param: 'locale' } }],
}

/** The settings rows of the current organisation, by id. */
export const settingsShape: Shape<Record<string, never>, readonly SettingsRow[]> = {
  id: 'fixture.organisationSettings',
  kind: 'shape',
  text: settingsText,
  params: [],
  tables: ['organisation_settings'],
}
