import { afterEach, describe, expect, it } from 'vitest'

import { device_sessionIdFactory, identityIdFactory } from '@workspace/ids'
import { CONTRACT_ROLES } from '@workspace/kernel'

import {
  MADE_AT,
  writeAccount,
  writeOrganisation,
  writeProfile,
  writeSession,
} from '../__fixtures__/accounts'
import { askerOf, outcomeOf } from '../__fixtures__/console-ports'
import { closeConsoleAuth, openConsoleAuth, signedUp } from '../__fixtures__/operators'
import { AccountDirectory } from '../account-directory'

import { readAccount } from './read.policy'

afterEach(closeConsoleAuth)

const DAY_MS = 24 * 60 * 60 * 1000

/** The instant `days` days after the accounts written here were made. */
const day = (days: number): Date => new Date(MADE_AT.getTime() + days * DAY_MS)

/** The use case over an in-memory directory, with an operator (ann) signed up. */
async function reading() {
  const auth = await openConsoleAuth()
  const ann = await signedUp(auth, 'ann@example.test', {
    role: CONTRACT_ROLES.operator,
    name: 'Ann',
  })
  const read = readAccount({ accounts: new AccountDirectory(auth.local) })

  return { auth, read: async (id: string) => outcomeOf(await read(askerOf(ann), { id })) }
}

describe('readAccount', () => {
  it("answers an operator the account's card: its marks, its ban's reason, its last seen device and its organisations", async () => {
    const { auth, read } = await reading()
    const cat = await writeAccount(auth.local, {
      email: 'cat@listed.test',
      name: 'Cat Signup',
      emailVerified: true,
      banned: true,
      banReason: 'spam',
      role: CONTRACT_ROLES.operator,
    })

    await writeProfile(auth.local, cat, 'Cat Stevens')
    await writeSession(auth.local, cat, { lastSeenAt: day(4), endedAt: day(4) })
    await writeOrganisation(auth.local, cat, {
      key: 'acme',
      name: 'Acme',
      role: CONTRACT_ROLES.admin,
    })

    expect(await read(cat)).toEqual({
      ok: {
        id: cat,
        name: 'Cat Stevens',
        email: 'cat@listed.test',
        emailVerified: true,
        createdAt: MADE_AT,
        hasProfile: true,
        lastSeenAt: day(4),
        operator: true,
        banned: true,
        banReason: 'spam',
        organisations: [{ key: 'acme', name: 'Acme', role: CONTRACT_ROLES.admin }],
      },
    })
  })

  it('answers account-gone for an id no account has, of the form of an id or not', async () => {
    const { read } = await reading()

    for (const id of [identityIdFactory.create(), device_sessionIdFactory.create(), 'nonsense']) {
      expect(await read(id)).toEqual({ refused: 'account-gone' })
    }
  })
})
