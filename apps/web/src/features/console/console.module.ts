import { CONTRACT_ROLES, CONTRACT_ROUTES } from '@workspace/kernel'

import { ACCOUNTS } from '../../platform/accounts.port'
import { defineModule, type LazyPage, type ModuleDef } from '../../platform/module'

import { ACCOUNTS_SERVICE, AccountsService } from './application/accounts.service'
import { AccountCardSearchSchema } from './domain/account-card.entity'
import { AccountSearchSchema } from './domain/account-search.entity'

/** The console's two pages, whose code the application's composition loads with the console's adapter. */
export interface ConsolePages {
  readonly UsersPage: LazyPage
  readonly AccountPage: LazyPage
}

/**
 * The platform operator's console: the platform's accounts, a page at a time, found by a part of
 * their email or name, and the card of one account with the actions an operator takes on it.
 * Its pages open for an operator alone; any other device gets the not-found page at the same
 * address, and never loads their code, which `pages` load (the composition's loaders, which bring
 * the console's adapter with them).
 */
export function consoleModule(pages: ConsolePages): ModuleDef {
  return defineModule({
    id: 'console',
    providers: [
      {
        provide: ACCOUNTS_SERVICE,
        useFactory: (container) => new AccountsService(container.get(ACCOUNTS)),
      },
    ],
    declarations: { UsersPage: pages.UsersPage, AccountPage: pages.AccountPage },
    routes: [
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
    ],
  })
}
