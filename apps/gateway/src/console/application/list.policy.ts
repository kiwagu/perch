import type { ResultAsync } from 'neverthrow'

import type { DataError } from '@workspace/data'

import type { AccountPage } from '../account-directory'

import type { ConsoleAsker, ConsolePorts } from './console.port'

/** What an operator asks a page of accounts for: a part of an email or a name, a page, a size. */
export interface ListInput {
  readonly q: string
  readonly page: number
  readonly size: 10 | 25 | 50
}

/**
 * The accounts whose email or shown name holds `q` in any case (empty, every account), page `page`
 * of `size`, the newest first, and their number in all; a page past the last holds none.
 */
export function listAccounts(
  ports: Pick<ConsolePorts, 'accounts'>,
): (asker: ConsoleAsker, input: ListInput) => ResultAsync<AccountPage, DataError> {
  return (_asker, { q, page, size }) => ports.accounts.list({ q, page, size })
}
