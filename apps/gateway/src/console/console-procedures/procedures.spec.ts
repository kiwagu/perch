import { errAsync } from 'neverthrow'
import { describe, expect, it, vi } from 'vitest'

import { dataError } from '@workspace/data'
import { identityIdFactory, two_factorIdFactory } from '@workspace/ids'
import { CONTRACT_VALUES } from '@workspace/kernel'
import { z } from '@workspace/zod'

import { deviceHeaders } from '../../auth/__fixtures__/auth-instance'
import {
  holdTurn,
  PASSWORD,
  signedInOn,
  turnsAsked,
} from '../../auth/auth-handler/__fixtures__/mount'
import { rpcEntry } from '../../rpc'
import { envelope, type RpcAsk, rpcRequest } from '../../rpc/__fixtures__/rpc-request'
import { admitted } from '../../tenants/__fixtures__/invitations'
import { banOf } from '../__fixtures__/ban-rows'
import {
  type ConsolePortsMount,
  consolePortsOnMount,
  OPERATOR_ADDRESS,
  signedInAs,
} from '../__fixtures__/console-ports'
import { setRole } from '../__fixtures__/operators'
import type { ConsolePorts } from '../application/console.port'

import { consoleProcedures } from './procedures'

/** The account the operator acts on. */
const BOB = 'bob@example.test'

/** Another account. */
const CAT = 'cat@example.test'

/** The most characters a name and an id have, as the contract says them. */
const { maxLength: MAX_NAME } = CONTRACT_VALUES['profile.name']
const { maxLength: MAX_ID } = CONTRACT_VALUES.id

/** The input of a list's first page. */
const FIRST_PAGE = { q: '', page: 1, size: 25 }

/**
 * The console's procedures served by the entry over `mounted`'s ports (or `ports`), the
 * failures `onFailure` heard kept in `failures`; `call` asks `/rpc/accounts/<action>` with
 * `input` as the operator, or as `ask` says.
 */
function served(mounted: ConsolePortsMount, ports: ConsolePorts = mounted.ports) {
  const failures: unknown[] = []
  const reads: string[] = []
  const onFailure = (error: unknown) => failures.push(error)
  const entry = rpcEntry({
    sessions: {
      read: (token) => {
        reads.push(token)

        return mounted.sessions.read(token)
      },
    },
    onFailure,
    log: { error: () => undefined },
    procedures: (os) => ({ accounts: consoleProcedures(os, ports, onFailure) }),
  })
  const call = async (action: string, input?: unknown, ask: RpcAsk = {}) =>
    envelope(
      await entry(
        rpcRequest(`/rpc/accounts/${action}`, { as: mounted.operator, body: input, ...ask }),
        OPERATOR_ADDRESS,
      ),
    )

  return { entry, failures, reads, call }
}

/** Bob signed up and never opened his link: his email is not verified. */
async function unverifiedBob(mounted: ConsolePortsMount) {
  await mounted.auth.api.signUpEmail({
    body: { name: 'Bob', email: BOB, password: PASSWORD, locale: 'en' },
    headers: deviceHeaders('tablet'),
  })
  await mounted.outbox.next(BOB)

  return mounted.identityOf(BOB)
}

/** A refusal of a use case, how the spec brings it about, and what the entry answers it with. */
interface Mapping {
  readonly code: string
  readonly status: number
  readonly ask: (mounted: ConsolePortsMount) => Promise<readonly [string, unknown]>
}

const MAPPINGS: readonly Mapping[] = [
  {
    code: 'name-required',
    status: 400,
    ask: async (mounted) => {
      const bob = await signedInOn(mounted, BOB, ['desk'])

      return ['rename', { id: bob.identity, name: '   ' }]
    },
  },
  {
    code: 'name-too-long',
    status: 400,
    ask: async (mounted) => {
      const bob = await signedInOn(mounted, BOB, ['desk'])

      return ['rename', { id: bob.identity, name: 'r'.repeat(MAX_NAME + 1) }]
    },
  },
  {
    code: 'failed',
    status: 409,
    // An account with no profile yet has no name to set.
    ask: async (mounted) => {
      const bob = await signedInOn(mounted, BOB, ['desk'])

      return ['rename', { id: bob.identity, name: 'Robert' }]
    },
  },
  {
    code: 'email-invalid',
    status: 400,
    ask: async (mounted) => {
      const bob = await signedInOn(mounted, BOB, ['desk'])

      return ['change-email', { id: bob.identity, email: 'no email' }]
    },
  },
  {
    code: 'email-taken',
    status: 409,
    ask: async (mounted) => {
      const bob = await signedInOn(mounted, BOB, ['desk'])

      await signedInOn(mounted, CAT, ['tablet'])

      return ['change-email', { id: bob.identity, email: CAT }]
    },
  },
  {
    code: 'account-gone',
    status: 404,
    ask: async () => ['read', { id: identityIdFactory.create() }],
  },
  {
    code: 'own-account',
    status: 409,
    ask: async (mounted) => ['ban', { id: mounted.operator.identity }],
  },
  {
    code: 'last-admin',
    status: 409,
    ask: async (mounted) => {
      const bob = await signedInOn(mounted, BOB, ['desk'])
      const cat = await signedInOn(mounted, CAT, ['tablet'])

      ;(
        await mounted.organisations.create({ identity: bob.identity, key: 'shared', name: 'S' })
      )._unsafeUnwrap()
      await admitted(mounted.organisations, {
        actor: bob.identity,
        key: 'shared',
        invitee: { id: cat.identity, email: CAT },
      })

      return ['remove', { id: bob.identity }]
    },
  },
  {
    code: 'verified-before',
    status: 409,
    ask: async (mounted) => {
      const bob = await signedInOn(mounted, BOB, ['desk'])

      return ['resend-verification', { id: bob.identity }]
    },
  },
  {
    code: 'two-factor-changed',
    status: 409,
    ask: async (mounted) => {
      const bob = await signedInOn(mounted, BOB, ['desk'])

      return ['remove-two-factor', { id: bob.identity, factor: two_factorIdFactory.create() }]
    },
  },
]

describe('consoleProcedures', () => {
  it.each(MAPPINGS)(
    'answers the refusal $code as its declared error, $status',
    async ({ code, status, ask }) => {
      const mounted = await consolePortsOnMount()
      const [action, input] = await ask(mounted)

      expect(await served(mounted).call(action, input)).toMatchObject({
        status,
        code,
        defined: true,
      })
    },
  )

  it('says when to ask again in data.retryAfter: 429 rate-limited past the reset mails of an email', async () => {
    const mounted = await consolePortsOnMount()
    const bob = await signedInOn(mounted, BOB, ['desk'])
    const { call } = served(mounted)

    for (let n = 1; n <= 3; n += 1) {
      expect(await call('send-reset', { id: bob.identity })).toMatchObject({ status: 200 })
    }

    const limited = await call('send-reset', { id: bob.identity })

    expect(limited).toMatchObject({ status: 429, code: 'rate-limited', defined: true })
    // Whole seconds, at least one, and nothing else.
    expect(
      z.strictObject({ retryAfter: z.number().int().min(1) }).safeParse(limited.data).success,
    ).toBe(true)
  })

  it('answers 500 internal to a failure of the directory, which onFailure hears once, with no cause in the answer', async () => {
    const error = dataError('data:QUERY_FAILED', 'the directory is gone', new Error('a secret'))
    const mounted = await consolePortsOnMount()
    const { call, failures } = served(mounted, {
      ...mounted.ports,
      accounts: { list: () => errAsync(error), read: () => errAsync(error) },
    })

    for (const [action, input] of [
      ['list', FIRST_PAGE],
      ['read', { id: mounted.operator.identity }],
    ] as const) {
      const answer = await call(action, input)

      expect(answer).toMatchObject({ status: 500, code: 'internal', defined: true })
      expect(answer.text).not.toContain('a secret')
      expect(answer.text).not.toContain('the directory is gone')
    }

    expect(failures).toEqual([error, error])
  })

  it("answers the list's accounts with their fields alone, no ban reason, createdAt a date on the wire", async () => {
    const mounted = await consolePortsOnMount()
    const bob = await signedInOn(mounted, BOB, ['desk'])
    const { call } = served(mounted)

    expect(await call('ban', { id: bob.identity, reason: 'spam' })).toMatchObject({ status: 200 })

    const answer = await call('list', { q: 'bob', page: 1, size: 10 })
    const body = z
      .object({
        json: z.object({
          accounts: z.array(
            z.looseObject({ id: z.string(), banned: z.boolean(), createdAt: z.string() }),
          ),
          total: z.number(),
        }),
        meta: z.array(z.unknown()),
      })
      .parse(JSON.parse(answer.text))

    expect(answer.status).toBe(200)
    expect(body.json.total).toBe(1)
    expect(Object.keys(body.json.accounts[0] ?? {}).sort()).toEqual(
      ['banned', 'createdAt', 'email', 'emailVerified', 'id', 'name', 'operator'].sort(),
    )
    expect(body.json.accounts[0]).toMatchObject({ id: bob.identity, banned: true })
    const createdAt = body.json.accounts[0]?.createdAt ?? expect.unreachable('an account listed')

    expect(new Date(createdAt).toISOString()).toBe(createdAt)
    // The date is named in `meta`, so the client reads it back as a `Date`.
    expect(body.meta).not.toEqual([])
  })

  it("answers the card's absent fields as null", async () => {
    const mounted = await consolePortsOnMount()
    const bob = await unverifiedBob(mounted)
    const answer = await served(mounted).call('read', { id: bob })
    const { json } = z
      .object({ json: z.object({ account: z.record(z.string(), z.unknown()) }) })
      .parse(JSON.parse(answer.text))

    expect(answer.status).toBe(200)
    expect(json.account).toMatchObject({
      id: bob,
      lastSeenAt: null,
      banReason: null,
      twoFactor: null,
      hasProfile: false,
      organisations: [],
    })
  })

  it('answers an action with no output 200 {}', async () => {
    const mounted = await consolePortsOnMount()
    const bob = await signedInOn(mounted, BOB, ['desk'])

    expect(await served(mounted).call('unban', { id: bob.identity })).toMatchObject({
      status: 200,
      text: '{}',
    })
  })

  it('finishes a call admitted before its role was taken away, and refuses the next', async () => {
    const mounted = await consolePortsOnMount()
    const bob = await signedInOn(mounted, BOB, ['desk'])
    const { call } = served(mounted)
    const release = await holdTurn(mounted.turns, bob.identity)

    try {
      const asked = turnsAsked(mounted.turns)
      const banning = call('ban', { id: bob.identity })

      // The call passed the session and the gate, and waits in the account's turn.
      await vi.waitFor(() => expect(asked(bob.identity)).toBe(1))
      await setRole(mounted, mounted.operator.identity, 'user')
      release()

      expect(await banning).toMatchObject({ status: 200 })
    } finally {
      release()
    }

    expect(await banOf(mounted.local, bob.identity)).toMatchObject({ banned: true })
    expect(await call('unban', { id: bob.identity })).toMatchObject({
      status: 403,
      code: 'not-operator',
    })
  })

  it('reads no account, limit or service for a refused call', async () => {
    const mounted = await consolePortsOnMount()
    const bob = await signedInOn(mounted, BOB, ['desk'])
    const asked: string[] = []
    const { accounts, limits, bans } = mounted.ports
    const { call } = served(mounted, {
      ...mounted.ports,
      accounts: {
        list: (search) => {
          asked.push('accounts.list')

          return accounts.list(search)
        },
        read: (identity) => {
          asked.push('accounts.read')

          return accounts.read(identity)
        },
      },
      limits: {
        emailChangeMail: (...args: Parameters<typeof limits.emailChangeMail>) => {
          asked.push('limits.emailChangeMail')

          return limits.emailChangeMail(...args)
        },
        resetMail: (...args: Parameters<typeof limits.resetMail>) => {
          asked.push('limits.resetMail')

          return limits.resetMail(...args)
        },
        verificationMail: (...args: Parameters<typeof limits.verificationMail>) => {
          asked.push('limits.verificationMail')

          return limits.verificationMail(...args)
        },
      },
      bans: {
        ban: (identity, reason) => {
          asked.push('bans.ban')

          return bans.ban(identity, reason)
        },
        unban: (identity) => {
          asked.push('bans.unban')

          return bans.unban(identity)
        },
      },
    })
    const nobody = signedInAs(bob, BOB, 'desk')

    expect(await call('ban', { id: bob.identity }, { token: null })).toMatchObject({ status: 401 })
    expect(await call('ban', { id: bob.identity }, { as: nobody })).toMatchObject({ status: 403 })
    expect(await call('send-reset', { id: bob.identity }, { device: null })).toMatchObject({
      status: 400,
    })
    expect(await call('list', FIRST_PAGE, { as: nobody })).toMatchObject({ status: 403 })
    expect(asked).toEqual([])
  })
})

describe('consoleProcedures: the order of the checks', () => {
  it('refuses a non-JSON body 400 before the caller is read, whoever sends it', async () => {
    const mounted = await consolePortsOnMount()
    const bob = await signedInOn(mounted, BOB, ['desk'])
    const { call, reads } = served(mounted)

    for (const ask of [{}, { token: null }, { as: signedInAs(bob, BOB, 'desk') }]) {
      expect(await call('ban', 'not json', ask)).toMatchObject({
        status: 400,
        code: 'bad-request',
        defined: true,
      })
    }

    expect(reads).toEqual([])
  })

  it('refuses an id of another form with a body of the wrong shape 400, not account-gone', async () => {
    const mounted = await consolePortsOnMount()

    expect(await served(mounted).call('rename', { id: 'nonsense', name: 7 })).toMatchObject({
      status: 400,
      code: 'bad-request',
    })
  })

  it('refuses an empty id 400', async () => {
    const mounted = await consolePortsOnMount()

    expect(await served(mounted).call('read', { id: '' })).toMatchObject({
      status: 400,
      code: 'bad-request',
    })
  })

  it('refuses an id past its length 400 at every procedure on an account, and answers one at its length account-gone', async () => {
    const mounted = await consolePortsOnMount()
    const { call } = served(mounted)
    const [atBound, past] = ['a'.repeat(MAX_ID), 'a'.repeat(MAX_ID + 1)]
    const others: Readonly<Record<string, object>> = {
      rename: { name: 'Robert' },
      'change-email': { email: 'robert@example.test' },
      'remove-two-factor': { factor: two_factorIdFactory.create() },
    }

    for (const action of [
      'read',
      'rename',
      'change-email',
      'ban',
      'unban',
      'revoke-sessions',
      'remove-two-factor',
      'send-reset',
      'resend-verification',
      'remove',
    ]) {
      expect(await call(action, { id: atBound, ...others[action] })).toMatchObject({
        status: 404,
        code: 'account-gone',
      })
      expect(await call(action, { id: past, ...others[action] })).toMatchObject({
        status: 400,
        code: 'bad-request',
      })
    }
  })

  it('refuses accounts.list without page or size 400', async () => {
    const mounted = await consolePortsOnMount()
    const { call } = served(mounted)

    for (const input of [{ size: 25 }, { page: 1 }, {}]) {
      expect(await call('list', input)).toMatchObject({ status: 400, code: 'bad-request' })
    }

    expect(await call('list', { page: 1, size: 25 })).toMatchObject({ status: 200 })
  })

  it('refuses a body key the action does not take 400', async () => {
    const mounted = await consolePortsOnMount()
    const bob = await signedInOn(mounted, BOB, ['desk'])
    const { call } = served(mounted)
    const id = bob.identity

    for (const [action, input] of [
      ['rename', { id, name: 'Robert', email: CAT }],
      ['change-email', { id, email: CAT, name: 'Cat' }],
      ['ban', { id, reason: 'spam', until: 'never' }],
      ['remove-two-factor', { id, factor: two_factorIdFactory.create(), all: true }],
    ] as const) {
      expect(await call(action, input)).toMatchObject({ status: 400, code: 'bad-request' })
    }

    expect(await banOf(mounted.local, id)).toMatchObject({ banned: false })
  })

  it('answers a method other than POST 405 before the caller is read', async () => {
    const mounted = await consolePortsOnMount()
    const { call, reads } = served(mounted)

    for (const method of ['GET', 'PUT', 'DELETE']) {
      expect(await call('list', undefined, { method })).toMatchObject({
        status: 405,
        code: 'method-not-allowed',
        allow: 'POST',
      })
    }

    expect(reads).toEqual([])
  })
})
