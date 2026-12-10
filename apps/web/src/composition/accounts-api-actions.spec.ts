import { describe, expect, it } from 'vitest'

import { type IdentityId, identityIdFactory } from '@workspace/ids'
import type { PlatformRole } from '@workspace/kernel'
import { CONTRACT_ROLES } from '@workspace/kernel'

import type { AccountsPort, Acted } from '../platform/accounts.port'

import { fakeFetch, respond, respondText } from './__fixtures__/gateway-fetch'
import { rpcRefused, rpcVoid } from './__fixtures__/rpc-answers'
import { accountsApi } from './accounts-api'

/** Where the tab reaches the gateway. */
const BASE = 'https://perch.test/backend'

const ann = { identity: identityIdFactory.create(), token: 'token-ann', signIn: 'sign-in-ann' }
const cara = identityIdFactory.create()

/** The client over `fetcher`, asking as Ann with her token, the roles dropped into `dropped`. */
function api(fetcher: ReturnType<typeof fakeFetch>['fetcher']) {
  const dropped: Array<readonly [IdentityId, PlatformRole]> = []
  const client = accountsApi(BASE, {
    credentials: () => ann,
    device: () => 'device-1',
    dropRole: (asker, role) => {
      dropped.push([asker.identity, role])
    },
    fetcher,
  })

  return { client, dropped }
}

/** One action of the card on Cara's account, as the port names it, with what it sends. */
interface Action {
  readonly name: string
  readonly run: (client: AccountsPort) => Acted<string>
  /** The procedure's path under the entry. */
  readonly path: string
  /** Its input. */
  readonly input: unknown
  /** The codes the gateway answers that are the action's own, besides `not-operator`. */
  readonly own: ReadonlyArray<readonly [status: number, code: string]>
}

const ACTIONS: readonly Action[] = [
  {
    name: 'rename',
    run: (client) => client.rename(cara, 'Cara Smith'),
    path: 'rename',
    input: { id: cara, name: 'Cara Smith' },
    own: [
      [400, 'name-required'],
      [400, 'name-too-long'],
      [404, 'account-gone'],
      [409, 'failed'],
    ],
  },
  {
    name: 'changeEmail',
    run: (client) => client.changeEmail(cara, 'cara@example.org'),
    path: 'change-email',
    input: { id: cara, email: 'cara@example.org' },
    own: [
      [400, 'email-invalid'],
      [409, 'email-taken'],
      [429, 'rate-limited'],
      [404, 'account-gone'],
    ],
  },
  {
    name: 'ban',
    run: (client) => client.ban(cara, 'spam'),
    path: 'ban',
    input: { id: cara, reason: 'spam' },
    own: [
      [409, 'own-account'],
      [404, 'account-gone'],
    ],
  },
  {
    name: 'unban',
    run: (client) => client.unban(cara),
    path: 'unban',
    input: { id: cara },
    own: [[404, 'account-gone']],
  },
  {
    name: 'revokeSessions',
    run: (client) => client.revokeSessions(cara),
    path: 'revoke-sessions',
    input: { id: cara },
    own: [
      [409, 'own-account'],
      [404, 'account-gone'],
    ],
  },
  {
    name: 'removeTwoFactor',
    run: (client) => client.removeTwoFactor(cara, 'tfa_shown'),
    path: 'remove-two-factor',
    input: { id: cara, factor: 'tfa_shown' },
    own: [
      [409, 'two-factor-changed'],
      [409, 'own-account'],
      [404, 'account-gone'],
    ],
  },
  {
    name: 'sendReset',
    run: (client) => client.sendReset(cara),
    path: 'send-reset',
    input: { id: cara },
    own: [
      [429, 'rate-limited'],
      [404, 'account-gone'],
    ],
  },
  {
    name: 'resendVerification',
    run: (client) => client.resendVerification(cara),
    path: 'resend-verification',
    input: { id: cara },
    own: [
      [409, 'verified-before'],
      [429, 'rate-limited'],
      [404, 'account-gone'],
    ],
  },
  {
    name: 'remove',
    run: (client) => client.remove(cara),
    path: 'remove',
    input: { id: cara },
    own: [
      [409, 'last-admin'],
      [409, 'own-account'],
      [404, 'account-gone'],
    ],
  },
]

/** A code of one action that another action does not answer with: `failed` there. */
const FOREIGN: Readonly<Record<string, readonly [number, string]>> = {
  rename: [409, 'email-taken'],
  changeEmail: [409, 'own-account'],
  ban: [429, 'rate-limited'],
  unban: [409, 'own-account'],
  revokeSessions: [409, 'last-admin'],
  removeTwoFactor: [409, 'verified-before'],
  sendReset: [409, 'verified-before'],
  resendVerification: [400, 'name-required'],
  remove: [429, 'rate-limited'],
}

describe("accountsApi's actions on an account", () => {
  it.each(ACTIONS)(
    '$name calls its procedure with the bearer token and the device, done on its empty answer',
    async (action) => {
      const { fetcher, sent } = fakeFetch(rpcVoid())

      expect((await action.run(api(fetcher).client))._unsafeUnwrap()).toBeUndefined()
      expect(sent).toEqual([
        {
          url: `${BASE}/rpc/accounts/${action.path}`,
          method: 'POST',
          authorization: 'Bearer token-ann',
          device: 'device-1',
          body: { json: action.input },
        },
      ])
    },
  )

  it.each(ACTIONS)(
    '$name fails with each of its own codes as the gateway answers it',
    async (action) => {
      for (const [status, code] of action.own) {
        // The entry says when to ask again with every rate-limited.
        const data = code === 'rate-limited' ? { retryAfter: 900 } : undefined
        const { fetcher } = fakeFetch(rpcRefused(code, status, data))

        expect((await action.run(api(fetcher).client))._unsafeUnwrapErr().code).toBe(code)
      }
    },
  )

  it.each(ACTIONS)(
    "$name fails with failed for a bad request, a code of another action, a 401, a 500, offline, and an answer that is no JSON or not the entry's",
    async (action) => {
      const [status, code] = FOREIGN[action.name] ?? expect.unreachable('a foreign code')
      const answers = [
        rpcRefused('bad-request', 400),
        // A code of another action, in the entry's own form (a wait with `rate-limited`).
        rpcRefused(code, status, code === 'rate-limited' ? { retryAfter: 900 } : undefined),
        rpcRefused('unauthorized', 401),
        rpcRefused('internal', 500),
        () => Promise.reject(new TypeError('Failed to fetch')),
        respondText(200, 'done'),
        // A JSON answer that is not the entry's: a proxy's or another route's.
        respond(200, { ok: true }),
        // Answers with no body, which the entry never gives a done action.
        () => Promise.resolve(new Response('', { status: 200 })),
        () => Promise.resolve(new Response(null, { status: 204 })),
        // A done action is answered 200 with `{}`, never another status or other keys.
        respond(200, { meta: [] }),
        respond(201, {}),
        respond(202, {}),
        // A redirect's status, which oRPC's link takes for done, though the entry never answers one.
        () =>
          Promise.resolve(
            new Response('{}', { status: 300, headers: { 'Content-Type': 'APPLICATION/JSON' } }),
          ),
        () => Promise.resolve(new Response(null, { status: 304 })),
        // A body that only names JSON among its media type's parameters.
        () =>
          Promise.resolve(
            new Response('{}', {
              status: 200,
              headers: { 'Content-Type': 'text/plain; profile=json' },
            }),
          ),
      ]

      for (const answer of answers) {
        const { client, dropped } = api(fakeFetch(answer).fetcher)

        expect((await action.run(client))._unsafeUnwrapErr().code).toBe('failed')
        expect(dropped).toEqual([])
      }
    },
  )

  it.each(ACTIONS)(
    "$name refused with not-operator takes operator off the asker's roles",
    async (action) => {
      const { client, dropped } = api(fakeFetch(rpcRefused('not-operator', 403)).fetcher)

      expect((await action.run(client))._unsafeUnwrapErr().code).toBe('not-operator')
      expect(dropped).toEqual([[ann.identity, CONTRACT_ROLES.operator]])
    },
  )

  it('sends the reason of a ban as typed, an empty one included, for the gateway to trim', async () => {
    const { fetcher, sent } = fakeFetch(rpcVoid())
    const { client } = api(fetcher)

    expect((await client.ban(cara, '')).isOk()).toBe(true)
    expect((await client.ban(cara, '  spam  ')).isOk()).toBe(true)

    expect(sent.map(({ body }) => body)).toEqual([
      { json: { id: cara, reason: '' } },
      { json: { id: cara, reason: '  spam  ' } },
    ])
  })

  it("passes the client's own fetch options on, its handling of a redirect included", async () => {
    const seen: RequestInit[] = []
    const { client } = api(async (_url, init) => {
      seen.push(init)

      return Response.json({})
    })

    expect((await client.unban(cara)).isOk()).toBe(true)
    expect(seen.map(({ redirect }) => redirect)).toEqual(['manual'])
  })

  it("sends the account's id as it is, in the input", async () => {
    const { fetcher, sent } = fakeFetch(rpcVoid())
    const odd = 'idn_a/b?c' as IdentityId

    expect((await api(fetcher).client.unban(odd)).isOk()).toBe(true)

    expect(sent.map(({ url, body }) => [url, body])).toEqual([
      [`${BASE}/rpc/accounts/unban`, { json: { id: odd } }],
    ])
  })
})
