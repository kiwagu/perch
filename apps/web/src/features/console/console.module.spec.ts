import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { Container } from '@workspace/di'
import { CONTRACT_ROLES, CONTRACT_ROUTES, CONTRACT_VALUES } from '@workspace/kernel'
import { loadScreens } from '@workspace/ui-contract'
import { z } from '@workspace/zod'

import { FakeAccounts } from '../../platform/__fixtures__/accounts'
import { ACCOUNTS } from '../../platform/accounts.port'

import { ACCOUNTS_SERVICE } from './application/accounts.service'
import { type ConsolePages, consoleModule } from './console.module'
import { ACCOUNT_SECTION_SOURCE, AccountCardSearchSchema } from './domain/account-card.entity'
import { ACCOUNTS_LIST_SOURCE, AccountSearchSchema } from './domain/account-search.entity'

const ROOT = join(import.meta.dirname, '../../../../..')

/** Pages of the console as a test gives them: their code loads nothing. */
const PAGES: ConsolePages = {
  UsersPage: { load: async () => () => null },
  AccountPage: { load: async () => () => null },
}

const defined = consoleModule(PAGES)

describe('consoleModule', () => {
  it("provides the accounts service over the console's port", async () => {
    const container = new Container().singleton(ACCOUNTS, () => new FakeAccounts()).child()

    for (const provider of defined.providers) {
      container.singleton(provider.provide, provider.useFactory)
    }

    const page = (
      await container.get(ACCOUNTS_SERVICE).list({ q: '', page: 1, size: 25 })
    )._unsafeUnwrap()

    expect(page.total).toBe(3)
  })

  it("routes operators to the platform's accounts, the size they chose kept across a search, and to an account's card", () => {
    expect(defined.routes).toEqual([
      {
        path: CONTRACT_ROUTES['console.users'],
        page: 'UsersPage',
        roles: [CONTRACT_ROLES.operator],
        history: 'push',
        retain: ['size'],
        search: AccountSearchSchema,
      },
      {
        path: CONTRACT_ROUTES['console.account'],
        page: 'AccountPage',
        roles: [CONTRACT_ROLES.operator],
        history: 'push',
        search: AccountCardSearchSchema,
      },
    ])
    expect(Object.keys(defined.declarations)).toEqual(['UsersPage', 'AccountPage'])
  })

  it('declares exactly the pages it is given, loading none of their code itself', () => {
    expect(defined.declarations).toEqual({
      UsersPage: PAGES.UsersPage,
      AccountPage: PAGES.AccountPage,
    })
  })

  it("reads the list from where the contract's list does", () => {
    const { screens } = loadScreens(ROOT)
    const users = screens?.screens.find((screen) => screen.id === 'console.users')

    expect(users?.anchors['console.users.list']?.source).toEqual(ACCOUNTS_LIST_SOURCE)
  })

  it("reads the card from where the contract's section does", () => {
    const { screens } = loadScreens(ROOT)
    const account = screens?.screens.find((screen) => screen.id === 'console.account')

    expect(account?.anchors['console.account.section']?.source).toEqual(ACCOUNT_SECTION_SOURCE)
  })

  it("takes an id the contract's length for the card, and none", () => {
    expect(z.parse(AccountCardSearchSchema, { id: 'idn_ann' })).toEqual({ id: 'idn_ann' })
    expect(z.parse(AccountCardSearchSchema, {})).toEqual({})
    expect(z.safeParse(AccountCardSearchSchema, { id: '' }).success).toBe(false)
    expect(
      z.safeParse(AccountCardSearchSchema, { id: 'i'.repeat(CONTRACT_VALUES.id.maxLength + 1) })
        .success,
    ).toBe(false)
  })
})
