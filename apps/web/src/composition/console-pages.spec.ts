import { describe, expect, it, vi } from 'vitest'

import { identityIdFactory } from '@workspace/ids'

import type { AccountsPort } from '../platform/accounts.port'

import type { AccountsDeps } from './accounts-api'
import {
  CONSOLE_PAGES,
  ConsoleNotLoadedException,
  type ConsolePageCode,
  consolePagesOver,
} from './console-pages'

/** The console's modules whose code has been loaded, by name. */
const loaded = vi.hoisted(() => new Set<string>())

vi.mock('./console-users', () => {
  loaded.add('users')

  return { Page: () => null, accountsApi: () => ({}) }
})

vi.mock('./console-account', () => {
  loaded.add('account')

  return { Page: () => null, accountsApi: () => ({}) }
})

/** What a request of the console is made with, here never asked. */
const DEPS: AccountsDeps = {
  credentials: () => ({ identity: identityIdFactory.create(), token: 'token', signIn: 'sign-in' }),
  device: () => 'device-1',
  dropRole: () => undefined,
}

/** A page's code whose adapter builder records what it was built with. */
function codeOf(built: unknown[]): ConsolePageCode {
  return {
    Page: () => null,
    accountsApi: (baseUrl, deps) => {
      built.push([baseUrl, deps])

      return {} as AccountsPort
    },
  }
}

describe("the console's pages", () => {
  it("loads no console code until a loader runs, then only that page's", async () => {
    expect([...loaded]).toEqual([])

    await CONSOLE_PAGES.UsersPage.load()

    expect([...loaded]).toEqual(['users'])
  })

  it('hands the adapter to the root once a page loaded', async () => {
    const built: unknown[] = []
    const { pages, accounts } = consolePagesOver({
      users: async () => codeOf(built),
      account: async () => codeOf(built),
    })

    expect(() => accounts('https://perch.test/backend')(DEPS)).toThrow(ConsoleNotLoadedException)

    await pages.AccountPage.load()

    expect(accounts('https://perch.test/backend')(DEPS)).toEqual({})
    expect(built).toEqual([['https://perch.test/backend', DEPS]])
  })

  it('keeps no builder from a load that failed, and hands it over at the next load', async () => {
    const built: unknown[] = []
    const users = vi
      .fn<() => Promise<ConsolePageCode>>()
      .mockRejectedValueOnce(new TypeError('Failed to fetch dynamically imported module'))
      .mockResolvedValueOnce(codeOf(built))
    const { pages, accounts } = consolePagesOver({ users, account: async () => codeOf(built) })

    await expect(pages.UsersPage.load()).rejects.toThrow('Failed to fetch')
    expect(() => accounts('https://perch.test/backend')(DEPS)).toThrow(ConsoleNotLoadedException)

    await pages.UsersPage.load()

    expect(accounts('https://perch.test/backend')(DEPS)).toEqual({})
  })
})
