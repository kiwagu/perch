import { afterEach, describe, expect, it } from 'vitest'

import { CONTRACT_ROLES } from '@workspace/kernel'

import { MADE_AT, writeAccount, writeProfile } from '../__fixtures__/accounts'
import { askerOf } from '../__fixtures__/console-ports'
import { closeConsoleAuth, openConsoleAuth, signedUp } from '../__fixtures__/operators'
import { AccountDirectory } from '../account-directory'

import { listAccounts } from './list.policy'

afterEach(closeConsoleAuth)

const DAY_MS = 24 * 60 * 60 * 1000

/** The instant `days` days after the accounts written here were made. */
const day = (days: number): Date => new Date(MADE_AT.getTime() + days * DAY_MS)

/** The use case over an in-memory directory, with an operator (ann) and bob signed up. */
async function listing() {
  const auth = await openConsoleAuth()
  const ann = await signedUp(auth, 'ann@example.test', {
    role: CONTRACT_ROLES.operator,
    name: 'Ann',
  })

  await signedUp(auth, 'bob@example.test', { name: 'Bob' })

  const list = listAccounts({ accounts: new AccountDirectory(auth.local) })

  return {
    auth,
    list: async (q: string, page: number, size: 10 | 25 | 50) =>
      (await list(askerOf(ann), { q, page, size }))._unsafeUnwrap(),
  }
}

describe('listAccounts', () => {
  it('answers an operator the page of accounts its search finds, with what the list shows of each and their number', async () => {
    const { auth, list } = await listing()
    const cat = await writeAccount(auth.local, {
      email: 'cat@listed.test',
      name: 'Cat',
      createdAt: day(1),
      emailVerified: true,
      banned: true,
      banReason: 'spam',
      role: CONTRACT_ROLES.operator,
    })
    const dan = await writeAccount(auth.local, { email: 'dan@listed.test', name: 'Dan' })

    await writeProfile(auth.local, dan, 'Daniel Quill')

    expect(await list('LISTED', 1, 10)).toEqual({
      accounts: [
        {
          id: cat,
          name: 'Cat',
          email: 'cat@listed.test',
          emailVerified: true,
          banned: true,
          operator: true,
          createdAt: day(1),
        },
        {
          id: dan,
          name: 'Daniel Quill',
          email: 'dan@listed.test',
          emailVerified: false,
          banned: false,
          operator: false,
          createdAt: MADE_AT,
        },
      ],
      total: 2,
    })
  })

  it('reads the page and the size it names', async () => {
    const { auth, list } = await listing()

    for (let index = 0; index < 30; index += 1) {
      await writeAccount(auth.local, { email: `user${index}@listed.test`, createdAt: day(-index) })
    }

    // The two accounts signed up here are the newest: the 30 written were made before them.
    expect((await list('', 1, 25)).total).toBe(32)
    expect((await list('', 1, 25)).accounts).toHaveLength(25)
    expect((await list('', 2, 25)).accounts).toHaveLength(7)
    expect((await list('', 4, 10)).accounts).toHaveLength(2)
    expect((await list('', 1, 50)).accounts).toHaveLength(32)
  })

  it('answers a page past the last with no account and the number of them all', async () => {
    const { list } = await listing()

    expect(await list('', 3, 10)).toEqual({ accounts: [], total: 2 })
    expect(await list('', Number.MAX_SAFE_INTEGER, 50)).toEqual({ accounts: [], total: 2 })
  })
})
