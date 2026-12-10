/**
 * The console's two pages as the application's modules declare them, and the console's adapter of
 * the `ACCOUNTS` port, which comes with their code: a page's loader brings the page and the
 * adapter's builder (`console-users.ts`, `console-account.ts`), and hands the builder to the root,
 * which builds the port the first time a console page resolves it. Nothing of the console, its
 * adapter or the gateway's client is in the first frame.
 */

import type { FunctionComponent } from 'react'

import { ExceptionBase } from '@workspace/kernel'

import type { ConsolePages } from '../features/console/console.module'
import type { AccountsPort } from '../platform/accounts.port'

import type { AccountsDeps, accountsApi } from './accounts-api'

/** What a console page's code brings: the page, and the builder of the console's adapter. */
export interface ConsolePageCode {
  readonly Page: FunctionComponent
  readonly accountsApi: typeof accountsApi
}

/** The loaders of the console's pages' code. */
export interface ConsoleLoaders {
  readonly users: () => Promise<ConsolePageCode>
  readonly account: () => Promise<ConsolePageCode>
}

/**
 * `ACCOUNTS` resolved before any console page loaded: only a console page, admitted for an
 * operator, resolves it, after its loader ran.
 */
export class ConsoleNotLoadedException extends ExceptionBase {
  readonly code = 'web:CONSOLE_NOT_LOADED'
}

/**
 * The pages over `loaders`, and the builder of the console's adapter they hand over: until a page
 * loaded, building the adapter throws; a load that failed hands nothing over, and the next one does.
 */
export function consolePagesOver(loaders: ConsoleLoaders) {
  const handed: { builder?: typeof accountsApi } = {}

  /** Keeps the builder `code` brings, and answers its page. */
  const handOver = (code: ConsolePageCode): FunctionComponent => {
    handed.builder = code.accountsApi

    return code.Page
  }

  const pages: ConsolePages = {
    UsersPage: { load: () => loaders.users().then(handOver) },
    AccountPage: { load: () => loaders.account().then(handOver) },
  }

  /** The console's adapter at `baseUrl`, built with the builder a page handed over. */
  const accounts =
    (baseUrl: string) =>
    (deps: AccountsDeps): AccountsPort => {
      if (handed.builder === undefined) {
        throw new ConsoleNotLoadedException('the console resolved its port before a page loaded')
      }

      return handed.builder(baseUrl, deps)
    }

  return { pages, accounts }
}

const loaded = consolePagesOver({
  // Dynamic imports: screens open only to a platform role (the operator's console), loaded when
  // such a route first opens for a device that holds the role, so no other user's first frame
  // carries them.
  users: () => import('./console-users'),
  account: () => import('./console-account'),
})

/** The console's pages, their code loaded when an operator first opens one. */
export const CONSOLE_PAGES: ConsolePages = loaded.pages

/** The console's adapter at `baseUrl`, once a console page loaded. */
export const consoleAccounts = loaded.accounts
