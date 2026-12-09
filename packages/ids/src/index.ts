/**
 * The single registry of entity id prefixes. A prefix is declared here once;
 * the database schema names the same prefix over each table (`-- @id <prefix>`)
 * and the modeling stage checks the two against each other in both directions.
 *
 * Validation depth is a process-wide mode chosen by the application's
 * composition root (`setValidationMode` from entity-id); this package never sets it.
 */

import { defineEntityPrefixes, type EntityIdOf } from 'entity-id'
import { withSchemas } from 'entity-id/schema'

import { allocateBoundId, boundIdOf } from './bound-id'

export { allocateBoundId, boundIdOf, boundRandomOf, isBoundId } from './bound-id'

export const registry = defineEntityPrefixes({
  identity: 'idn',
  profile: 'prf',
  tenant: 'tnt',
  membership: 'mbr',
  device_session: 'dvs',
  note: 'nte',
  settings: 'stg',
  organisation_settings: 'ost',
  account: 'acc',
  verification: 'vrf',
  invitation: 'inv',
  two_factor: 'tfa',
  passkey: 'pkey',
  job: 'job',
} as const)

export type EntityKind = keyof typeof registry.prefixes

export type IdentityId = EntityIdOf<typeof registry.prefixes, 'identity'>

export type ProfileId = EntityIdOf<typeof registry.prefixes, 'profile'>

export type TenantId = EntityIdOf<typeof registry.prefixes, 'tenant'>

export type MembershipId = EntityIdOf<typeof registry.prefixes, 'membership'>

export type DeviceSessionId = EntityIdOf<typeof registry.prefixes, 'device_session'>

export type NoteId = EntityIdOf<typeof registry.prefixes, 'note'>

export type SettingsId = EntityIdOf<typeof registry.prefixes, 'settings'>

export type OrganisationSettingsId = EntityIdOf<typeof registry.prefixes, 'organisation_settings'>

export type AccountId = EntityIdOf<typeof registry.prefixes, 'account'>

export type VerificationId = EntityIdOf<typeof registry.prefixes, 'verification'>

export type InvitationId = EntityIdOf<typeof registry.prefixes, 'invitation'>

export type TwoFactorId = EntityIdOf<typeof registry.prefixes, 'two_factor'>

export type PasskeyId = EntityIdOf<typeof registry.prefixes, 'passkey'>

export type JobId = EntityIdOf<typeof registry.prefixes, 'job'>

export const {
  identityIdFactory,
  profileIdFactory,
  tenantIdFactory,
  membershipIdFactory,
  device_sessionIdFactory,
  noteIdFactory,
  settingsIdFactory,
  organisation_settingsIdFactory,
  accountIdFactory,
  verificationIdFactory,
  invitationIdFactory,
  two_factorIdFactory,
  passkeyIdFactory,
  jobIdFactory,
} = registry.factories

export const idSchemas = withSchemas(registry)

/**
 * Mints an id of `kind` bound to its creator (`allocateBoundId`), typed as the kind's id, with the
 * seed the creator's create carries so the gateway can check the binding; `stable` mints the one
 * id a creator gets from a fixed seed and time segment, the same on every call.
 */
function boundOf<K extends EntityKind>(kind: K) {
  type Minted = { readonly id: EntityIdOf<typeof registry.prefixes, K>; readonly seed: string }

  return {
    allocate: async (creator: string): Promise<Minted> => {
      const { id, seed } = await allocateBoundId(registry.prefixes[kind], creator)

      return { id: idSchemas[kind].schema.parse(id), seed }
    },
    stable: async (creator: string, seed: string, time: string): Promise<Minted> => ({
      id: idSchemas[kind].schema.parse(
        await boundIdOf(registry.prefixes[kind], creator, seed, time),
      ),
      seed,
    }),
  }
}

/** The kinds whose rows are created with ids bound to their creator: those of tables read by rows. */
export const boundIds = { note: boundOf('note') }
