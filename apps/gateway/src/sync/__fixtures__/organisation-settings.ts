/**
 * What an admin's device pushes to an organisation's tenant region when it writes the
 * organisation's settings: the one row under the id the organisation's key gives, created empty
 * and given a language later, written through the replica's write path on a region document of
 * the device's own and exported as the update bytes a push carries. Only an admin may create or
 * change the row, so a member's push of the same change is refused.
 */

import type { ResultAsync } from 'neverthrow'

import type { Command, DataError } from '@workspace/data'
import type { RegionDoc } from '@workspace/replica'

import createSettingsText from './create-organisation-settings.surql'
import { updateOf } from './profile'
import setLocaleText from './set-organisation-locale.surql'

/** The settings row of the organisation whose key is `key`. */
export const settingsIdOf = (key: string): string => `ost_${key}`

const id = { name: 'id', type: 'record<organisation_settings>' } as const

const createSettings: Command<{ id: string }> = {
  id: 'gateway.fixture.createOrganisationSettings',
  kind: 'command',
  text: createSettingsText,
  params: [id],
  tables: ['organisation_settings'],
  region: 'tenant',
  ops: [{ op: 'create', record: 'id', fields: {} }],
}

const setLocale: Command<{ id: string; locale: string }> = {
  id: 'gateway.fixture.setOrganisationLocale',
  kind: 'command',
  text: setLocaleText,
  params: [id, { name: 'locale', type: 'string' }],
  tables: ['organisation_settings'],
  region: 'tenant',
  ops: [{ op: 'set', record: 'id', field: 'locale', value: { param: 'locale' } }],
}

/** Creates the organisation's settings row in the device's document; answers with the update to push. */
export function settingsCreate(
  doc: RegionDoc,
  settings: { readonly id: string },
): ResultAsync<Uint8Array<ArrayBuffer>, DataError> {
  return updateOf(doc, createSettings, settings)
}

/** Sets the language of a settings row the device's document holds; answers with the update to push. */
export function settingsLocale(
  doc: RegionDoc,
  settings: { readonly id: string; readonly locale: string },
): ResultAsync<Uint8Array<ArrayBuffer>, DataError> {
  return updateOf(doc, setLocale, settings)
}
