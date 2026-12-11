// @vitest-environment jsdom
import { createMemoryHistory, Outlet, RouterProvider } from '@tanstack/react-router'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { identityIdFactory } from '@workspace/ids'
import type { PlatformRole } from '@workspace/kernel'
import { CONTRACT_ROLES, CONTRACT_ROUTES } from '@workspace/kernel'

import { FakeAccounts, opal, una } from '../../../../../platform/__fixtures__/accounts'
import { underAppI18n } from '../../../../../platform/__fixtures__/app-i18n'
import { fakeServices, fakeSession } from '../../../../../platform/__fixtures__/session'
import { ACCOUNTS } from '../../../../../platform/accounts.port'
import { ConfirmGuardContext } from '../../../../../platform/confirm-guard.port'
import { createAppRouter } from '../../../../../platform/router'
import { renderWithProviders } from '../../../../../test-utils'
import { consoleModule } from '../../../console.module'
import { UsersContainer } from '../users/users.container'

import { AccountContainer } from './account.container'

const OPERATOR: ReadonlySet<PlatformRole> = new Set([CONTRACT_ROLES.operator])

/** The console's module over its pages themselves, as the app's loaders hand them over. */
const CONSOLE = consoleModule({
  UsersPage: { load: async () => UsersContainer },
  AccountPage: { load: async () => AccountContainer },
})

/** Opal, signed in: one value, as the session hands it out until it changes. */
const signedIn = { id: opal.id, email: opal.email }

/** Una's account as the fake gateway holds it: a profile, in one organisation as its admin. */
function withUna(): FakeAccounts {
  const accounts = new FakeAccounts()

  accounts.rows = [
    opal,
    { ...una, organisations: [{ key: 'acme', name: 'Acme', role: CONTRACT_ROLES.admin }] },
  ]

  return accounts
}

/**
 * The card on the application's router for Opal, an operator, over `accounts`, opened at `at`; the
 * frame's question before a destructive action is `confirm`'s answer (yes at once by default).
 */
async function openCard(
  accounts: FakeAccounts,
  at: string,
  confirm: (control: string) => Promise<boolean> = () => Promise.resolve(true),
  locale: 'en' | 'es' = 'en',
) {
  const session = {
    ...fakeSession().session,
    current: () => signedIn,
    roles: () => OPERATOR,
  }
  const services = fakeServices(session)

  services.container.singleton(ACCOUNTS, () => accounts)

  const router = createAppRouter({
    modules: [CONSOLE],
    session,
    layout: () => <Outlet />,
    history: createMemoryHistory({ initialEntries: [at] }),
  })

  renderWithProviders(
    <ConfirmGuardContext.Provider value={{ before: confirm }}>
      <RouterProvider router={router} />
    </ConfirmGuardContext.Provider>,
    { container: services.container, locale },
  )
  await screen.findByTestId('console.account.back-link')

  return router
}

const byId = <E extends HTMLElement = HTMLElement>(id: string) => screen.getByTestId<E>(id)

/** Waits for the card to show the account read, in its section. */
const ready = () =>
  waitFor(() => expect(byId('console.account.section').getAttribute('data-state')).toBe('ready'))

/** The reads of the card the fake gateway took. */
const reads = (accounts: FakeAccounts) => accounts.calls.filter(([kind]) => kind === 'read')

describe('AccountContainer on the router', () => {
  it('reads the account the address names and shows it', async () => {
    const accounts = withUna()

    await openCard(accounts, `${CONTRACT_ROUTES['console.account']}?id=${una.id}`)
    await ready()

    expect(byId('console.account.heading').textContent).toBe('Una')
    expect(byId('console.account.email-cell').textContent).toBe(una.email)
    expect(byId('console.account.organisations.role-badge').getAttribute('data-value')).toBe(
      CONTRACT_ROLES.admin,
    )
    expect(reads(accounts)).toEqual([['read', una.id]])
  })

  it.each([
    ['names no account', CONTRACT_ROUTES['console.account']],
    ['names something that is no identity id', `${CONTRACT_ROUTES['console.account']}?id=nobody`],
  ])('says account-gone where the address %s, asking nobody', async (_case, at) => {
    const accounts = withUna()

    await openCard(accounts, at)

    expect((await screen.findByTestId('console.account.error')).getAttribute('data-code')).toBe(
      'account-gone',
    )
    expect(accounts.calls).toEqual([])
    expect(screen.queryByTestId('console.account.section')).toBeNull()
  })

  it('says account-gone for an account no longer there', async () => {
    await openCard(
      withUna(),
      `${CONTRACT_ROUTES['console.account']}?id=${identityIdFactory.create()}`,
    )

    expect((await screen.findByTestId('console.account.error')).getAttribute('data-code')).toBe(
      'account-gone',
    )
  })

  it('renames the account and shows the name read again', async () => {
    const accounts = withUna()

    await openCard(accounts, `${CONTRACT_ROUTES['console.account']}?id=${una.id}`)
    await ready()

    fireEvent.change(byId('console.account.name.name-input'), { target: { value: 'Una Smith' } })
    fireEvent.click(byId('console.account.name.save-button'))

    await waitFor(() => expect(byId('console.account.heading').textContent).toBe('Una Smith'))
    expect(accounts.calls).toEqual([
      ['read', una.id],
      ['rename', una.id, 'Una Smith'],
      ['read', una.id],
    ])
  })

  it('empties the new email once its mail is on its way, the email kept', async () => {
    const accounts = withUna()

    await openCard(accounts, `${CONTRACT_ROUTES['console.account']}?id=${una.id}`)
    await ready()

    const input = byId<HTMLInputElement>('console.account.email.email-input')

    fireEvent.change(input, { target: { value: 'una@example.org' } })
    fireEvent.click(byId('console.account.email.send-button'))

    await waitFor(() => expect(input.value).toBe(''))
    expect(accounts.calls).toContainEqual(['changeEmail', una.id, 'una@example.org'])
    expect(byId('console.account.email-cell').textContent).toBe(una.email)
  })

  it('shows a taken email under its field, the email kept as typed', async () => {
    const accounts = withUna()

    await openCard(accounts, `${CONTRACT_ROUTES['console.account']}?id=${una.id}`)
    await ready()
    accounts.refuse('changeEmail', 'email-taken')

    const input = byId<HTMLInputElement>('console.account.email.email-input')

    fireEvent.change(input, { target: { value: 'opal@example.test' } })
    fireEvent.click(byId('console.account.email.send-button'))

    expect(
      (await screen.findByTestId('console.account.email.error')).getAttribute('data-code'),
    ).toBe('email-taken')
    expect(input.value).toBe('opal@example.test')
    expect(input.getAttribute('aria-invalid')).toBe('true')
  })

  it('bans the account with its reason, then lifts the ban', async () => {
    const accounts = withUna()

    await openCard(accounts, `${CONTRACT_ROUTES['console.account']}?id=${una.id}`)
    await ready()

    fireEvent.change(byId('console.account.ban.reason-input'), { target: { value: 'spam' } })
    fireEvent.click(byId('console.account.ban.ban-button'))

    await screen.findByTestId('console.account.banned-badge')
    expect(byId('console.account.reason-cell').textContent).toContain('spam')
    expect(screen.queryByTestId('console.account.ban.ban-button')).toBeNull()
    expect(screen.queryByTestId('console.account.ban.reason-input')).toBeNull()

    fireEvent.click(byId('console.account.ban.unban-button'))

    await screen.findByTestId('console.account.ban.ban-button')
    expect(screen.queryByTestId('console.account.banned-badge')).toBeNull()
    expect(screen.queryByTestId('console.account.reason-cell')).toBeNull()
    expect(byId<HTMLInputElement>('console.account.ban.reason-input').value).toBe('')
    expect(accounts.calls).toContainEqual(['ban', una.id, 'spam'])
    expect(accounts.calls).toContainEqual(['unban', una.id])
  })

  it('resets the factor the card showed when pressed, though the card is read again while the question waits', async () => {
    const accounts = withUna()
    const factorOn = (twoFactor: string) => {
      accounts.rows = accounts.rows.map((row) => (row.id === una.id ? { ...row, twoFactor } : row))
    }
    let answer: (go: boolean) => void = () => {}
    const question = new Promise<boolean>((resolve) => {
      answer = resolve
    })

    factorOn('tfa_shown')
    await openCard(accounts, `${CONTRACT_ROUTES['console.account']}?id=${una.id}`, (control) =>
      control === 'console.account.two-factor.remove-button' ? question : Promise.resolve(true),
    )
    await ready()
    fireEvent.click(byId('console.account.two-factor.remove-button'))

    // While the question waits, the factor is turned on anew and the card is read again.
    factorOn('tfa_anew')

    const before = reads(accounts).length

    fireEvent.click(byId('console.account.reset.send-button'))
    await waitFor(() => expect(reads(accounts).length).toBeGreaterThan(before))
    await act(async () => {
      answer(true)
      await question
    })

    await waitFor(() =>
      expect(accounts.calls).toContainEqual(['removeTwoFactor', una.id, 'tfa_shown']),
    )
    expect(accounts.calls).not.toContainEqual(['removeTwoFactor', una.id, 'tfa_anew'])
  })

  it('moves to the accounts once the account is removed', async () => {
    const accounts = withUna()
    const router = await openCard(accounts, `${CONTRACT_ROUTES['console.account']}?id=${una.id}`)

    await ready()
    fireEvent.click(byId('console.account.removal.remove-button'))

    await waitFor(() =>
      expect(router.state.location.pathname).toBe(CONTRACT_ROUTES['console.users']),
    )
    expect(accounts.rows.some((row) => row.id === una.id)).toBe(false)
    await screen.findByTestId('console.users.heading')
  })

  it('stays on the card with last-admin when the removal is refused, the card read again', async () => {
    const accounts = withUna()
    const router = await openCard(accounts, `${CONTRACT_ROUTES['console.account']}?id=${una.id}`)

    await ready()
    accounts.refuse('remove', 'last-admin')
    fireEvent.click(byId('console.account.removal.remove-button'))

    expect(
      (await screen.findByTestId('console.account.removal.error')).getAttribute('data-code'),
    ).toBe('last-admin')
    await waitFor(() => expect(reads(accounts)).toHaveLength(2))
    expect(router.state.location.pathname).toBe(CONTRACT_ROUTES['console.account'])
    expect(byId('console.account.organisations.item').getAttribute('data-id')).toBe('acme')
  })

  it('keeps the card shown while it is read again after an action', async () => {
    const accounts = withUna()

    await openCard(accounts, `${CONTRACT_ROUTES['console.account']}?id=${una.id}`)
    await ready()

    accounts.hold = true
    fireEvent.click(byId('console.account.reset.send-button'))
    act(() => accounts.release())

    await waitFor(() => expect(reads(accounts)).toHaveLength(2))
    expect(byId('console.account.section').getAttribute('data-state')).toBe('ready')
    expect(byId('console.account.heading').textContent).toBe('Una')

    act(() => accounts.release())
    await waitFor(() => expect(accounts.calls).toContainEqual(['sendReset', una.id]))
  })

  it("starts afresh on another account's card", async () => {
    const accounts = withUna()
    const router = await openCard(accounts, `${CONTRACT_ROUTES['console.account']}?id=${una.id}`)

    await ready()
    accounts.refuse('sendReset', 'rate-limited')
    fireEvent.click(byId('console.account.reset.send-button'))
    await screen.findByTestId('console.account.reset.error')

    await act(() =>
      router.navigate({ to: CONTRACT_ROUTES['console.account'], search: { id: opal.id } }),
    )

    await waitFor(() => expect(byId('console.account.heading').textContent).toBe('Opal'))
    expect(screen.queryByTestId('console.account.reset.error')).toBeNull()
  })
})

describe('AccountContainer in each language', () => {
  /** The address of a card for an id of no account's form: the card says it is gone, asking nothing. */
  const GONE = `${CONTRACT_ROUTES['console.account']}?id=nonsense`

  it('shows its strings in English, its gone account included', async () => {
    await openCard(withUna(), GONE)

    expect(byId('console.account.back-link').textContent).toContain('Accounts')
    expect((await screen.findByTestId('console.account.error')).textContent).toContain(
      'There is no such account.',
    )
  })

  it('shows its strings in Spanish where Spanish is the language, its gone account included', async () => {
    await openCard(withUna(), GONE, undefined, 'es')

    expect(byId('console.account.back-link').textContent).toContain('Cuentas')
    expect((await screen.findByTestId('console.account.error')).textContent).toContain(
      'No existe esa cuenta.',
    )
  })

  it("follows a change of the language while open: its strings at once, the application's once their catalog loaded", async () => {
    const session = { ...fakeSession().session, current: () => signedIn, roles: () => OPERATOR }
    const services = fakeServices(session)

    services.container.singleton(ACCOUNTS, () => withUna())

    const router = createAppRouter({
      modules: [CONSOLE],
      session,
      layout: () => <Outlet />,
      history: createMemoryHistory({ initialEntries: [GONE] }),
    })
    const app = underAppI18n(<RouterProvider router={router} />, services)
    const back = await screen.findByTestId('console.account.back-link')

    expect([back.textContent, app.appText()]).toEqual(['Accounts', 'Starting Perch…'])

    app.chooseSpanish()

    await waitFor(() => expect(back.textContent).toBe('Cuentas'))
    expect(app.appText()).toBe('Starting Perch…')

    await app.loadSpanish()

    expect([back.textContent, app.appText()]).toEqual(['Cuentas', 'Iniciando Perch…'])
  })
})
