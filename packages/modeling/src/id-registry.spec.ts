import { describe, expect, it } from 'vitest'

import { registry } from '@workspace/ids'

import { checkIdRegistry } from './id-registry'
import type { SchemaModel } from './schema-structure'

const table = (idPrefix?: string) => ({
  fields: {},
  asserts: {},
  indexes: {},
  ...(idPrefix ? { idPrefix } : {}),
})

describe('checkIdRegistry', () => {
  it('accepts a schema whose @id prefixes match the registry both ways', () => {
    const schema: SchemaModel = {
      tables: {
        identity: table('idn'),
        profile: table('prf'),
        tenant: table('tnt'),
        membership: table('mbr'),
        device_session: table('dvs'),
        note: table('nte'),
        settings: table('stg'),
        organisation_settings: table('ost'),
        account: table('acc'),
        verification: table('vrf'),
        invitation: table('inv'),
        two_factor: table('tfa'),
        passkey: table('pkey'),
        job: table('job'),
        member: table(),
        _replica_update: table(),
      },
    }

    expect(checkIdRegistry(schema, registry.prefixes)).toEqual([])
  })

  it('reports a table whose prefix the registry does not know or names differently', () => {
    const schema: SchemaModel = {
      tables: {
        identity: table('idx'),
        profile: table('prf'),
        tenant: table('tnt'),
        membership: table('mbr'),
        device_session: table('dvs'),
        note: table('nte'),
        settings: table('stg'),
        organisation_settings: table('ost'),
        account: table('acc'),
        verification: table('vrf'),
        invitation: table('inv'),
        two_factor: table('tfa'),
        passkey: table('pkey'),
        job: table('job'),
        team: table('tem'),
      },
    }

    expect(checkIdRegistry(schema, registry.prefixes)).toEqual([
      'table identity declares -- @id idx but the id registry gives identity the prefix idn',
      'table team declares -- @id tem but the id registry has no kind team',
    ])
  })

  it('reports a registry kind without a table or without an @id on its table', () => {
    const schema: SchemaModel = { tables: { identity: table(), note: table() } }

    expect(checkIdRegistry(schema, registry.prefixes)).toEqual([
      'the id registry declares identity = idn but table identity has no -- @id idn',
      'the id registry declares profile = prf but the schema has no table profile',
      'the id registry declares tenant = tnt but the schema has no table tenant',
      'the id registry declares membership = mbr but the schema has no table membership',
      'the id registry declares device_session = dvs but the schema has no table device_session',
      'the id registry declares note = nte but table note has no -- @id nte',
      'the id registry declares settings = stg but the schema has no table settings',
      'the id registry declares organisation_settings = ost but the schema has no table organisation_settings',
      'the id registry declares account = acc but the schema has no table account',
      'the id registry declares verification = vrf but the schema has no table verification',
      'the id registry declares invitation = inv but the schema has no table invitation',
      'the id registry declares two_factor = tfa but the schema has no table two_factor',
      'the id registry declares passkey = pkey but the schema has no table passkey',
      'the id registry declares job = job but the schema has no table job',
    ])
  })
})
