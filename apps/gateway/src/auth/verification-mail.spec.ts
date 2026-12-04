import { runWithTransaction } from '@better-auth/core/context'
import { signJWT } from 'better-auth/crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { LocalDb } from '@workspace/data'
import { interceptQueries, openTestDb } from '@workspace/data/testing'
import { identityIdFactory } from '@workspace/ids'
import { manualClock } from '@workspace/replica/testing'
import { z } from '@workspace/zod'

import { DIRECTORY, NAMESPACE } from '../config'
import { MailQueue } from '../mail'
import identityEnsureStatement from '../mail/__fixtures__/identity-ensure.surql'
import { isMailEnqueue } from '../mail/__fixtures__/mail-enqueue'
import { linkToken, Outbox } from '../mail/__fixtures__/outbox'

import { AUTH_SECRET } from './__fixtures__/auth-instance'
import settingsLocaleStatement from './__fixtures__/settings-locale.surql'
import { readVerificationToken, verificationKey } from './account-links'
import { SIGN_UP_FLOOR_MS } from './auth-handler'
import { ANN, mountedOnRealAuth, pastFloor, signUpRequest } from './auth-handler/__fixtures__/mount'
import type { AuthLog } from './auth-log'
import { verificationLink, verificationMailer } from './verification-mail'

const opened: LocalDb[] = []

afterEach(async () => {
  for (const local of opened.splice(0)) {
    await local.close()
  }
})

/** A recognisable address and token: neither may reach a log line. */
const ADDRESS = 'ann@example.test'
/** Better Auth's token of a verification link, minted as it mints one: signed with its secret. */
const TOKEN = await signJWT({ email: ADDRESS }, AUTH_SECRET, 24 * 60 * 60)
/** When Better Auth's token expires, in ms since the epoch. */
const TOKEN_EXPIRES_MS =
  z.object({ exp: z.number() }).parse(JSON.parse(atob(TOKEN.split('.')[1] ?? ''))).exp * 1000
const NOW = Date.UTC(2026, 11, 4, 10)

interface MailerOptions {
  /** The read of the account's settings fails. */
  readonly settingsFail?: boolean
  /** The directory refuses to queue the mail. */
  readonly queueFails?: boolean
}

async function mailer(options: MailerOptions = {}) {
  const local = (await openTestDb({ namespace: NAMESPACE, database: DIRECTORY }))._unsafeUnwrap()
  const outbox = new Outbox(local)
  const lines: Array<{ code: string; message: string }> = []
  const log: AuthLog = {
    error: ({ code }, message) => lines.push({ code, message }),
    warn: ({ code }, message) => lines.push({ code, message }),
  }
  const directory = options.settingsFail
    ? interceptQueries(local, (text) => {
        if (text.includes('FROM ONLY settings')) {
          throw new Error(`the directory is down for ${ADDRESS}`)
        }
      })
    : local
  const clock = manualClock(NOW)
  const queue = new MailQueue({
    directory: options.queueFails
      ? interceptQueries(local, (text) => {
          if (isMailEnqueue(text)) {
            throw new Error(`the directory refused ${ADDRESS} ${TOKEN}`)
          }
        })
      : local,
    clock,
    log,
  })

  const mail = verificationMailer({
    queue,
    directory,
    publicUrl: 'https://localhost:5443',
    secret: AUTH_SECRET,
  })

  opened.push(local)

  return {
    local,
    outbox,
    queue,
    lines,
    clock,
    /** Sends as Better Auth does, once the account it names exists, as Better Auth made it. */
    send: async (data: { readonly user: unknown; readonly token: string }) => {
      const account = z.object({ id: z.string(), email: z.string() }).safeParse(data.user)

      if (account.success) {
        await local.db.query(identityEnsureStatement, {
          identity: account.data.id,
          email: account.data.email,
        })
      }

      return mail(data)
    },
  }
}

const user = (locale: string) => ({
  id: identityIdFactory.create(),
  email: ADDRESS,
  name: 'Ann',
  locale,
})

/** How long a test waits for the mail it started, and nobody awaits, to report its failure. */
const REPORT_WAIT_MS = 2_000

/**
 * Waits, polling, until the mail that was started and not awaited has reported exactly `expected`;
 * fails once `REPORT_WAIT_MS` passed without it.
 */
const reported = (lines: readonly unknown[], expected: readonly unknown[]) =>
  vi.waitFor(() => expect(lines).toEqual(expected), { timeout: REPORT_WAIT_MS, interval: 5 })

describe('verificationMailer', () => {
  it("starts the mail and returns before it is sent, linking to the front's user.verify-email", async () => {
    const { outbox, send } = await mailer()

    await send({ user: user('en'), token: TOKEN })

    expect(await outbox.sent()).toEqual([])

    const mail = await outbox.next(ADDRESS)

    expect(mail.text).toContain('https://localhost:5443/verify-email?token=')
    expect(mail.subject).toBe('Confirm your email for Perch')
  })

  it("names the account the mail goes to in its link's token, beside Better Auth's token", async () => {
    const { outbox, send } = await mailer()
    const account = user('en')

    await send({ user: account, token: TOKEN })

    const token = linkToken(await outbox.next(ADDRESS))

    expect(await readVerificationToken(token, verificationKey(AUTH_SECRET))).toEqual({
      purpose: 'verify-email',
      identity: account.id,
      token: TOKEN,
    })
    // Better Auth's secret itself does not read it: the key is the link's own.
    expect(await readVerificationToken(token, AUTH_SECRET)).toBeUndefined()
  })

  it('writes the mail of an account an organisation invited in its starting language', async () => {
    const mounted = await mountedOnRealAuth()

    await mounted.invitedTo({ key: 'acme', email: ANN, locale: 'es' })
    await pastFloor(
      mounted.clock,
      mounted.route(signUpRequest(ANN), '203.0.113.7'),
      SIGN_UP_FLOOR_MS,
    )

    expect((await mounted.outbox.next(ANN)).subject).toBe('Confirma tu correo para Perch')
  })

  it('writes in the language the account signed up in while it has no settings', async () => {
    const { outbox, send } = await mailer()

    await send({ user: user('es'), token: TOKEN })

    expect((await outbox.next(ADDRESS)).subject).toBe('Confirma tu correo para Perch')
  })

  it("writes in its settings' language once it has settings", async () => {
    const { local, outbox, send } = await mailer()
    const account = user('en')

    await local.db.query(settingsLocaleStatement, { identity: account.id, locale: 'es' })
    await send({ user: account, token: TOKEN })

    expect((await outbox.next(ADDRESS)).subject).toBe('Confirma tu correo para Perch')
  })

  it('sends nothing when the settings cannot be read, and reports it by its code', async () => {
    const { outbox, lines, send } = await mailer({ settingsFail: true })

    await send({ user: user('es'), token: TOKEN })
    await reported(lines, [
      {
        code: 'mail:LOCALE_UNREADABLE',
        message: 'the language of a verification mail could not be read',
      },
    ])

    expect(await outbox.sent()).toEqual([])
    expect(JSON.stringify(lines)).not.toMatch(/MARKER|ann@example\.test/)
    expect(JSON.stringify(lines)).not.toContain(TOKEN)
  })

  it('reports a mail that names no account by its code, and sends nothing', async () => {
    const { outbox, lines, send } = await mailer()

    await send({ user: { email: ADDRESS }, token: TOKEN })
    await reported(lines, [
      { code: 'mail:SEND_FAILED', message: 'the account of a verification mail could not be read' },
    ])

    expect(await outbox.sent()).toEqual([])
  })

  // An account written before the column had a default reads with no language: it gets no mail
  // in a guessed one, and the failure is reported.
  it.each([
    ['no language', (({ locale: _none, ...account }) => account)(user('en'))],
    ['an empty language', { ...user('en'), locale: null }],
  ])(
    'sends nothing to an otherwise valid account with %s, and reports it by its code',
    async (_label, account) => {
      const { outbox, lines, send } = await mailer()

      await send({ user: account, token: TOKEN })
      await reported(lines, [
        {
          code: 'mail:SEND_FAILED',
          message: 'the account of a verification mail could not be read',
        },
      ])

      expect(await outbox.sent()).toEqual([])
    },
  )

  it('reports a mail the directory did not queue by its code, nothing of its address or token', async () => {
    const { lines, send } = await mailer({ queueFails: true })

    await send({ user: user('en'), token: TOKEN })
    await reported(lines, [
      { code: 'data:WRITE_FAILED', message: 'a verification mail could not be queued' },
    ])

    expect(JSON.stringify(lines)).not.toMatch(/MARKER|ann@example\.test/)
    expect(JSON.stringify(lines)).not.toContain(TOKEN)
  })

  it('queues the check of its link: the account, and the expiry Better Auth gave its token', async () => {
    const { outbox, queue, send, clock } = await mailer()
    const account = user('en')

    // The gateway's clock moved on since Better Auth minted the token: the check keeps its expiry.
    await clock.advance(60 * 60 * 1000)
    await send({ user: account, token: TOKEN })
    await queue.drained()

    expect(await outbox.queued()).toEqual([
      expect.objectContaining({
        check: { link: 'verification', identity: account.id, expiresAt: TOKEN_EXPIRES_MS },
        identity: account.id,
      }),
    ])
  })

  it('queues nothing for a token Better Auth did not sign, and reports it by its code', async () => {
    const { outbox, queue, lines, send } = await mailer()

    await send({ user: user('en'), token: 'a.b.c' })
    await queue.drained()

    expect(lines).toEqual([
      { code: 'mail:SEND_FAILED', message: 'the token of a verification mail could not be read' },
    ])
    expect(await outbox.queued()).toEqual([])
  })

  it("queues a mail sent inside Better Auth's transaction only once the transaction ended", async () => {
    const { outbox, queue, send } = await mailer()
    const adapter = { transaction: <T>(run: (trx: unknown) => Promise<T>) => run({}) }

    await runWithTransaction(adapter as never, async () => {
      await send({ user: user('en'), token: TOKEN })
      await new Promise((resolve) => setTimeout(resolve, 50))
      await queue.drained()

      expect(await outbox.queued()).toEqual([])
    })
    await queue.drained()

    expect(await outbox.queued()).toHaveLength(1)
  })

  it('puts the token into the link as a search parameter', () => {
    expect(verificationLink('https://localhost:5443', 'a+b/c=')).toBe(
      'https://localhost:5443/verify-email?token=a%2Bb%2Fc%3D',
    )
  })
})
