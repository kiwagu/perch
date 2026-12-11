import { describe, expect, it, vi } from 'vitest'

import { type IdentityId, identityIdFactory } from '@workspace/ids'
import type { PlatformRole } from '@workspace/kernel'
import { CONTRACT_ROLES } from '@workspace/kernel'
import { PROCEDURE_CODES, type ProcedureName } from '@workspace/rpc/codes'

import {
  BAN_CODES,
  CHANGE_EMAIL_CODES,
  LIST_CODES,
  READ_CODES,
  REMOVE_CODES,
  REMOVE_TWO_FACTOR_CODES,
  RENAME_CODES,
  RESEND_VERIFICATION_CODES,
  REVOKE_SESSIONS_CODES,
  SEND_RESET_CODES,
  UNBAN_CODES,
} from '../platform/accounts.port'

import { fakeFetch, respond, respondText } from './__fixtures__/gateway-fetch'
import { rpcOk, rpcRefused } from './__fixtures__/rpc-answers'
import { sharedStorage } from './__fixtures__/shared-storage'
import { signedIn, signedOut } from './__fixtures__/signed-in'
import { type AccountsDeps, accountsApi } from './accounts-api'
import { SessionRoles } from './session'
import {
  type KeptDevice,
  type MemoryStorage,
  rolesKeyOf,
  savedRoles,
  savedSession,
  saveRoles,
} from './storage'

const ann: KeptDevice = {
  identity: { id: identityIdFactory.create(), email: 'ann@example.test' },
  token: 'token-ann',
  memberships: [],
  revision: 0,
}

const bob: KeptDevice = {
  identity: { id: identityIdFactory.create(), email: 'bob@example.test' },
  token: 'token-bob',
  memberships: [],
  revision: 0,
}

const cara = identityIdFactory.create()

/** Where the tab reaches the gateway. */
const BASE = 'https://perch.test/backend'

/** Cara's account as the gateway lists it: verified, an operator, never banned. */
const caraListed = {
  id: cara,
  name: 'Cara',
  email: 'cara@example.test',
  emailVerified: true,
  banned: false,
  operator: true,
  createdAt: new Date('2026-10-01T08:00:00.000Z'),
}

/** Cara's card as the gateway answers it: never seen, no ban reason, one organisation. */
const caraCard = {
  ...caraListed,
  hasProfile: false,
  lastSeenAt: null,
  banReason: null,
  twoFactor: null,
  organisations: [{ key: 'acme', name: 'Acme', role: CONTRACT_ROLES.admin }],
}

/** The client over `fetcher`, asking as Ann with her token, the roles dropped into `dropped`. */
function api(
  fetcher: ReturnType<typeof fakeFetch>['fetcher'],
  overrides: Partial<AccountsDeps> = {},
) {
  const dropped: Array<readonly [IdentityId, PlatformRole]> = []
  const client = accountsApi(BASE, {
    credentials: () => ({ identity: ann.identity.id, token: ann.token, signIn: 'sign-in-ann' }),
    device: () => 'device-1',
    dropRole: (asker, role) => {
      dropped.push([asker.identity, role])
    },
    fetcher,
    ...overrides,
  })

  return { client, dropped }
}

const search = { q: 'car', page: 2, size: 10 } as const

describe('accountsApi', () => {
  it("reads a page of the platform's accounts with the bearer token and the device, its times as dates", async () => {
    const { fetcher, sent } = fakeFetch(rpcOk({ accounts: [caraListed], total: 11 }))
    const { client } = api(fetcher)

    expect((await client.list(search))._unsafeUnwrap()).toEqual({
      accounts: [caraListed],
      total: 11,
    })
    expect(sent).toEqual([
      {
        url: `${BASE}/rpc/accounts/list`,
        method: 'POST',
        authorization: 'Bearer token-ann',
        device: 'device-1',
        body: { json: search },
      },
    ])
  })

  it('reads the credentials once a call, as it starts', async () => {
    const credentials = vi.fn(() => ({
      identity: ann.identity.id,
      token: ann.token,
      signIn: 'sign-in-ann',
    }))
    const { fetcher } = fakeFetch(rpcOk({ accounts: [], total: 0 }))
    const { client } = api(fetcher, { credentials })

    expect((await client.list({ q: '', page: 1, size: 25 })).isOk()).toBe(true)
    expect(credentials).toHaveBeenCalledTimes(1)
  })

  it('sends the search text as it is typed', async () => {
    const { fetcher, sent } = fakeFetch(rpcOk({ accounts: [], total: 0 }))

    expect((await api(fetcher).client.list({ q: ' Ann & co ', page: 1, size: 50 })).isOk()).toBe(
      true,
    )
    expect(sent.map(({ body }) => body)).toEqual([{ json: { q: ' Ann & co ', page: 1, size: 50 } }])
  })

  it('asks nothing for a page size the console does not take, and fails with failed', async () => {
    const { fetcher, sent } = fakeFetch(rpcOk({ accounts: [], total: 0 }))

    expect(
      (await api(fetcher).client.list({ q: '', page: 1, size: 7 }))._unsafeUnwrapErr().code,
    ).toBe('failed')
    expect(sent).toEqual([])
  })

  it('reads one account with its organisations, what it lacks (null) left out', async () => {
    const { fetcher, sent } = fakeFetch(rpcOk({ account: caraCard }))

    expect((await api(fetcher).client.read(cara))._unsafeUnwrap()).toEqual({
      ...caraListed,
      hasProfile: false,
      organisations: [{ key: 'acme', name: 'Acme', role: CONTRACT_ROLES.admin }],
    })
    expect(sent.map(({ url, body }) => [url, body])).toEqual([
      [`${BASE}/rpc/accounts/read`, { json: { id: cara } }],
    ])
  })

  it('reads when an account was last seen, as a date, and why it was banned', async () => {
    const { fetcher } = fakeFetch(
      rpcOk({
        account: {
          ...caraCard,
          banned: true,
          lastSeenAt: new Date('2026-10-18T09:30:00.000Z'),
          banReason: 'spam',
        },
      }),
    )

    expect((await api(fetcher).client.read(cara))._unsafeUnwrap()).toMatchObject({
      banned: true,
      lastSeenAt: new Date('2026-10-18T09:30:00.000Z'),
      banReason: 'spam',
    })
  })

  it('reads the second factor the account has on, and none while it is off', async () => {
    const on = fakeFetch(rpcOk({ account: { ...caraCard, twoFactor: 'tfa_shown' } }))
    const off = fakeFetch(rpcOk({ account: caraCard }))

    expect((await api(on.fetcher).client.read(cara))._unsafeUnwrap()).toMatchObject({
      twoFactor: 'tfa_shown',
    })
    expect((await api(off.fetcher).client.read(cara))._unsafeUnwrap()).not.toHaveProperty(
      'twoFactor',
    )
  })

  it("fails with each action's own codes: account-gone for a read, not-operator for both", async () => {
    const gone = fakeFetch(rpcRefused('account-gone', 404))
    const refused = fakeFetch(rpcRefused('not-operator', 403))

    expect((await api(gone.fetcher).client.read(cara))._unsafeUnwrapErr().code).toBe('account-gone')
    expect((await api(refused.fetcher).client.list(search))._unsafeUnwrapErr().code).toBe(
      'not-operator',
    )
    expect((await api(refused.fetcher).client.read(cara))._unsafeUnwrapErr().code).toBe(
      'not-operator',
    )
  })

  it('fails with failed for a code its action does not have, and for an answer of another shape', async () => {
    const badRequest = fakeFetch(rpcRefused('bad-request', 400))
    const goneForAList = fakeFetch(rpcRefused('account-gone', 404))
    const malformed = fakeFetch(rpcOk({ accounts: [{ ...caraListed, id: 'cara' }], total: 1 }))
    const missing = fakeFetch(rpcOk({ accounts: [{ ...caraListed, email: undefined }], total: 1 }))

    for (const { fetcher } of [badRequest, goneForAList, malformed, missing]) {
      expect((await api(fetcher).client.list(search))._unsafeUnwrapErr().code).toBe('failed')
    }
  })

  it('fails with failed, naming it no answer of the entry, for an empty answer of a list', async () => {
    const empty = fakeFetch(() => Promise.resolve(new Response('', { status: 200 })))
    const failure = (await api(empty.fetcher).client.list(search))._unsafeUnwrapErr()

    expect(failure.code).toBe('failed')
    expect(failure.message).toBe('the gateway answered 200, not as its entry answers')
  })

  it("fails with failed for the front's page instead of the gateway's answer", async () => {
    const front = fakeFetch(respondText(502, '<html><body>Bad Gateway</body></html>'))
    const failure = (await api(front.fetcher).client.read(cara))._unsafeUnwrapErr()

    expect(failure.code).toBe('failed')
    expect(failure.message).not.toMatch(/html|Bad Gateway/)
  })

  it('fails with failed on a 401 without a second request, offline, and on a 500, naming no body', async () => {
    const dead = fakeFetch(rpcRefused('unauthorized', 401), rpcOk({ accounts: [], total: 0 }))
    const unreachable = fakeFetch(() => Promise.reject(new TypeError('Failed to fetch')))
    const broken = fakeFetch(respond(500, { json: { code: 'internal', secret: 'hunter2' } }))
    const deadApi = api(dead.fetcher)

    expect((await deadApi.client.list(search))._unsafeUnwrapErr().code).toBe('failed')
    expect(dead.sent).toHaveLength(1)
    expect(deadApi.dropped).toEqual([])
    expect((await api(unreachable.fetcher).client.read(cara))._unsafeUnwrapErr().code).toBe(
      'failed',
    )

    const failure = (await api(broken.fetcher).client.read(cara))._unsafeUnwrapErr()

    expect(failure.code).toBe('failed')
    expect(failure.message).not.toMatch(/hunter2/)
  })

  it("fails with failed, dropping no role, for a refusal not in the entry's exact form", async () => {
    const refusal = (status: number) => ({
      json: { defined: true, code: 'not-operator', status, message: 'not-operator' },
    })

    for (const answer of [
      // A failure of the front carrying a refusal's body.
      respond(502, refusal(403)),
      // A refusal whose body names another status than its code's.
      respond(401, refusal(401)),
      // A refusal of the front's own, in a body with a key the entry never writes.
      respond(403, { proxy: true, ...refusal(403) }),
      // One whose message is not its code, as the entry writes it.
      respond(403, {
        json: { defined: true, code: 'not-operator', status: 403, message: 'access denied' },
      }),
      // One with data its code never carries.
      respond(403, { json: { ...refusal(403).json, data: { reason: 'proxy' } } }),
      // One with a key inside the refusal that the entry never writes.
      respond(403, { json: { ...refusal(403).json, reason: 'proxy' } }),
    ]) {
      const { client, dropped } = api(fakeFetch(answer).fetcher)
      const failure = (await client.read(cara))._unsafeUnwrapErr()

      // Refused as no answer of the entry, before oRPC's link reads the body.
      expect(failure.code).toBe('failed')
      expect(failure.message).toMatch(/^the gateway answered \d{3}, not as its entry answers$/)
      expect(dropped).toEqual([])
    }
  })

  it('fails with failed for a wait that is no whole number of seconds from one', async () => {
    for (const retryAfter of [0, 1.5, undefined, '900']) {
      const { fetcher } = fakeFetch(
        respond(429, {
          json: {
            defined: true,
            code: 'rate-limited',
            status: 429,
            message: 'rate-limited',
            ...(retryAfter === undefined ? {} : { data: { retryAfter } }),
          },
        }),
      )

      expect((await api(fetcher).client.sendReset(cara))._unsafeUnwrapErr().code).toBe('failed')
    }

    const { fetcher } = fakeFetch(rpcRefused('rate-limited', 429, { retryAfter: 1 }))

    expect((await api(fetcher).client.sendReset(cara))._unsafeUnwrapErr().code).toBe('rate-limited')
  })

  it('fails with failed for a wait that comes with data the entry never writes', async () => {
    const { fetcher } = fakeFetch(
      rpcRefused('rate-limited', 429, { retryAfter: 900, reason: 'proxy' }),
    )

    expect((await api(fetcher).client.sendReset(cara))._unsafeUnwrapErr().code).toBe('failed')
  })

  it("fails with failed, naming it no answer of the entry, for a redirect's status", async () => {
    const moved = fakeFetch(respond(300, { json: { accounts: [], total: 0 } }))
    const unchanged = fakeFetch(() => Promise.resolve(new Response(null, { status: 304 })))

    expect((await api(moved.fetcher).client.list(search))._unsafeUnwrapErr()).toEqual({
      code: 'failed',
      message: 'the gateway answered 300, not as its entry answers',
    })
    expect((await api(unchanged.fetcher).client.read(cara))._unsafeUnwrapErr()).toEqual({
      code: 'failed',
      message: 'the gateway answered 304, not as its entry answers',
    })
  })

  it("fails with failed for a page whose meta is not the entry's", async () => {
    const { fetcher } = fakeFetch(respond(200, { json: { accounts: [], total: 0 }, meta: null }))

    expect((await api(fetcher).client.list(search))._unsafeUnwrapErr().code).toBe('failed')
  })

  it('asks nothing while the tab holds no credentials, and fails with failed', async () => {
    const { fetcher, sent } = fakeFetch(rpcOk({ accounts: [], total: 0 }))
    const { client, dropped } = api(fetcher, { credentials: () => undefined })

    expect((await client.list(search))._unsafeUnwrapErr().code).toBe('failed')
    expect(sent).toEqual([])
    expect(dropped).toEqual([])
  })

  it('fails with failed, asking nothing, from a base that is no absolute address', async () => {
    const { fetcher, sent } = fakeFetch(rpcOk({ accounts: [], total: 0 }))
    const client = accountsApi('/backend', {
      credentials: () => ({ identity: ann.identity.id, token: ann.token, signIn: 'sign-in-ann' }),
      device: () => 'device-1',
      dropRole: () => undefined,
      fetcher,
    })

    expect((await client.list(search))._unsafeUnwrapErr().code).toBe('failed')
    expect(sent).toEqual([])
  })

  it('takes operator off the roles of the sign-in that asked on a not-operator, and on nothing else', async () => {
    const refused = api(fakeFetch(rpcRefused('not-operator', 403)).fetcher)
    const gone = api(fakeFetch(rpcRefused('account-gone', 404)).fetcher)

    expect((await refused.client.read(cara))._unsafeUnwrapErr().code).toBe('not-operator')
    expect((await gone.client.read(cara))._unsafeUnwrapErr().code).toBe('account-gone')

    expect(refused.dropped).toEqual([[ann.identity.id, CONTRACT_ROLES.operator]])
    expect(gone.dropped).toEqual([])
  })
})

/** Each list of the port, by the procedure it is the codes of. */
const PORT_LISTS: ReadonlyArray<readonly [ProcedureName, readonly string[]]> = [
  ['accounts.list', LIST_CODES],
  ['accounts.read', READ_CODES],
  ['accounts.rename', RENAME_CODES],
  ['accounts.change-email', CHANGE_EMAIL_CODES],
  ['accounts.ban', BAN_CODES],
  ['accounts.unban', UNBAN_CODES],
  ['accounts.revoke-sessions', REVOKE_SESSIONS_CODES],
  ['accounts.remove-two-factor', REMOVE_TWO_FACTOR_CODES],
  ['accounts.send-reset', SEND_RESET_CODES],
  ['accounts.resend-verification', RESEND_VERIFICATION_CODES],
  ['accounts.remove', REMOVE_CODES],
]

describe('the port of the console', () => {
  it.each(PORT_LISTS)("takes %s's list from the procedure's codes, failed once", (name, list) => {
    expect(list).toEqual([...new Set([...PROCEDURE_CODES[name], 'failed'])])
  })
})

/** A `fetch` whose one answer waits until the test lets it go. */
function heldFetch(answer: () => Promise<Response>) {
  let release: () => void = () => {}
  const released = new Promise<void>((resolve) => {
    release = resolve
  })
  const { fetcher, sent } = fakeFetch(() => released.then(answer))

  return { fetcher, sent, release }
}

/** The credentials a tab showing `shown()` reads from its storage, as the composition root does. */
const credentialsOf = (storage: MemoryStorage, shown: () => IdentityId | undefined) => () => {
  const identity = shown()
  const saved = savedSession(storage)

  return identity !== undefined && saved?.identity === identity
    ? { identity, token: saved.token, signIn: saved.signIn }
    : undefined
}

describe('a not-operator answered after the browser changed accounts', () => {
  it("takes operator off the record of the identity that asked, and leaves the identity now signed in alone, in this tab's storage and another's", async () => {
    const browser = sharedStorage()
    const here = browser.tab()
    const other = browser.tab()
    let shown: IdentityId | undefined = ann.identity.id

    const annSession = signedIn(here, ann)

    saveRoles(here, annSession, [CONTRACT_ROLES.operator])

    const roles = new SessionRoles({ storage: here, shown: () => shown })
    const told = vi.fn()

    roles.subscribe(told)

    const held = heldFetch(rpcRefused('not-operator', 403))
    const client = accountsApi(BASE, {
      credentials: credentialsOf(here, () => shown),
      device: () => 'device-1',
      dropRole: (asker, role) => roles.drop(asker, role),
      fetcher: held.fetcher,
    })
    const asked = client.list(search)

    // Another tab signs Ann out and Bob in, an operator; this tab follows and shows Bob.
    const bobSession = signedIn(other, bob)

    saveRoles(other, bobSession, [CONTRACT_ROLES.operator])
    shown = bob.identity.id

    held.release()

    expect((await asked)._unsafeUnwrapErr().code).toBe('not-operator')
    expect(held.sent.map(({ authorization }) => authorization)).toEqual(['Bearer token-ann'])
    expect(savedRoles(here, annSession)).toEqual([])
    expect(savedRoles(here, bobSession)).toEqual([CONTRACT_ROLES.operator])
    expect(savedRoles(other, bobSession)).toEqual([CONTRACT_ROLES.operator])
    expect([...roles.current()]).toEqual([CONTRACT_ROLES.operator])
    expect(told).toHaveBeenCalled()
  })

  it("leaves the operator role of the same account's later sign-in alone", async () => {
    const browser = sharedStorage()
    const here = browser.tab()
    const other = browser.tab()
    const first = signedIn(here, ann)

    saveRoles(here, first, [CONTRACT_ROLES.operator])

    const roles = new SessionRoles({ storage: here, shown: () => ann.identity.id })
    const held = heldFetch(rpcRefused('not-operator', 403))
    const client = accountsApi(BASE, {
      credentials: credentialsOf(here, () => ann.identity.id),
      device: () => 'device-1',
      dropRole: (asker, role) => roles.drop(asker, role),
      fetcher: held.fetcher,
    })
    const asked = client.list(search)

    // Another tab signs Ann out and in again, an operator again by then; its welcome kept that.
    signedOut(other)

    const again = signedIn(other, { ...ann, token: 'token-ann-again' })

    saveRoles(other, again, [CONTRACT_ROLES.operator])
    held.release()

    expect((await asked)._unsafeUnwrapErr().code).toBe('not-operator')
    expect(savedRoles(here, again)).toEqual([CONTRACT_ROLES.operator])
    expect(savedRoles(other, again)).toEqual([CONTRACT_ROLES.operator])
    expect([...roles.current()]).toEqual([CONTRACT_ROLES.operator])
  })

  it('creates no record for an identity that had none', async () => {
    const browser = sharedStorage()
    const here = browser.tab()

    const session = signedIn(here, ann)

    const roles = new SessionRoles({ storage: here, shown: () => ann.identity.id })
    const client = accountsApi(BASE, {
      credentials: credentialsOf(here, () => ann.identity.id),
      device: () => 'device-1',
      dropRole: (asker, role) => roles.drop(asker, role),
      fetcher: fakeFetch(rpcRefused('not-operator', 403)).fetcher,
    })

    expect((await client.read(cara))._unsafeUnwrapErr().code).toBe('not-operator')
    expect(here.get(rolesKeyOf(session.signIn))).toBeUndefined()
  })
})
