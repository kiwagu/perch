import { errAsync, okAsync, ResultAsync } from 'neverthrow'
import { afterEach, describe, expect, it } from 'vitest'

import type { DataError, LocalDb } from '@workspace/data'
import { interceptQueries } from '@workspace/data/testing'
import type { Locale } from '@workspace/i18n/translator'
import { idSchemas, invitationIdFactory } from '@workspace/ids'
import { CONTRACT_ROLES, type TenantRole } from '@workspace/kernel'
import { createLogger } from '@workspace/logger'

import { deviceHeaders, openAuth, signUpOn } from '../../auth/__fixtures__/auth-instance'
import settingsLocaleStatement from '../../auth/__fixtures__/settings-locale.surql'
import { MailQueue } from '../../mail'
import { isMailEnqueue } from '../../mail/__fixtures__/mail-enqueue'
import type { Outbox } from '../../mail/__fixtures__/outbox'

import { invitationLink } from './link'
import { InvitationMails } from './mails'

const closers: Array<() => Promise<void>> = []

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()))
})

const ANN = 'ann@example.test'
const BOB = 'bob@example.test'
const CAROL = 'carol@example.test'
const TOKEN = 'tok_MARKER_0123'
const KEY = 'acme'
const PUBLIC_URL = 'https://localhost:5443'
const INVITATION = invitationIdFactory.create()

interface HarnessOptions {
  /** What queuing a mail waits for, or `failing` to make it fail: at once unless named. */
  readonly queuing?: Promise<void> | 'failing'
  /** Makes a query of the directory fail when its text says so. */
  readonly failing?: (text: string) => boolean
  /** What every read of the settings' language answers, as a directory whose settings hold it. */
  readonly settingsAnswer?: unknown
  /** Makes every query of the directory throw at once, not reject. */
  readonly throwingAtOnce?: boolean
  /**
   * The default language of the invitation's organisation: none unless named; `unreadable` fails
   * its read, and a promise answers it once settled.
   */
  readonly organisationLocale?: Locale | 'unreadable' | Promise<Locale | undefined>
}

/**
 * The directory with every read of the settings' language answering `answer`: the schema refuses a
 * language it does not speak, so only an answer made up here can name one.
 */
function answeringSettings(local: LocalDb, answer: unknown): LocalDb {
  const query = (text: string, bindings?: Record<string, unknown>) =>
    text.includes('FROM ONLY settings') ? Promise.resolve([answer]) : local.db.query(text, bindings)
  const db = new Proxy(local.db, {
    get(target, property) {
      if (property === 'query') {
        return query
      }

      const value: unknown = Reflect.get(target, property)

      return typeof value === 'function' ? (value as () => unknown).bind(target) : value
    },
  })

  return { ...local, db }
}

/**
 * The directory whose every query throws at once, before it hands anything back: `interceptQueries`
 * turns a throw into a rejection, so only a directory built by hand reaches the code that starts a
 * query.
 */
function throwingAtOnce(local: LocalDb): LocalDb {
  const db = new Proxy(local.db, {
    get(target, property) {
      if (property === 'query') {
        return () => {
          throw new Error(`the directory threw at once for ${BOB}`)
        }
      }

      const value: unknown = Reflect.get(target, property)

      return typeof value === 'function' ? (value as () => unknown).bind(target) : value
    },
  })

  return { ...local, db }
}

/**
 * Ann (the inviter, signed up in `inviterLocale`) and Bob (signed up in `bobLocale`) over one
 * directory, and the invitation mails as the gateway builds them: its log lines kept as parsed
 * JSON, as the gateway's own logger writes them.
 */
async function harness(
  inviterLocale: Locale = 'en',
  bobLocale: Locale = 'en',
  options: HarnessOptions = {},
) {
  const opened = await openAuth()

  closers.push(opened.close)

  const ann = await signUpOn(opened.auth, ANN, deviceHeaders('laptop'), {
    locale: inviterLocale,
    name: 'Ann',
  })
  const bob = await signUpOn(opened.auth, BOB, deviceHeaders('phone'), {
    locale: bobLocale,
    name: 'Bob',
  })
  const lines: string[] = []
  const log = createLogger('organisations', {
    level: 'error',
    format: 'json',
    destination: { write: (line) => lines.push(line) },
  })
  const failing = options.failing
  const directory =
    failing === undefined
      ? opened.local
      : interceptQueries(opened.local, (text) => {
          if (failing(text)) {
            throw new Error(`the directory is down for ${BOB}`)
          }
        })
  const answering =
    options.settingsAnswer === undefined
      ? directory
      : answeringSettings(directory, options.settingsAnswer)
  const read = options.throwingAtOnce === true ? throwingAtOnce(answering) : answering
  /** The organisations whose default language was asked, by key. */
  const asked: string[] = []
  const { queuing } = options
  const queue = new MailQueue({
    directory:
      queuing === undefined
        ? opened.local
        : interceptQueries(opened.local, (text) => {
            if (!isMailEnqueue(text)) {
              return undefined
            }

            if (queuing === 'failing') {
              throw new Error(`the directory refused ${CAROL} ${TOKEN}`)
            }

            return queuing
          }),
    clock: opened.clock,
    log,
  })
  const mails = new InvitationMails({
    queue,
    directory: read,
    organisationLocale: (key) => {
      asked.push(key)

      const named = options.organisationLocale

      if (named instanceof Promise) {
        return ResultAsync.fromSafePromise<Locale | undefined, DataError>(named)
      }

      return named === 'unreadable'
        ? errAsync<Locale | undefined, DataError>({
            code: 'data:QUERY_FAILED',
            message: `the settings of ${key} could not be read`,
          })
        : okAsync<Locale | undefined, DataError>(named)
    },
    link: (token) => invitationLink(PUBLIC_URL, token),
  })
  const identities = {
    ann: idSchemas.identity.schema.parse(ann.user.id),
    bob: idSchemas.identity.schema.parse(bob.user.id),
  }

  return {
    ...opened,
    mails,
    queue,
    identities,
    asked,
    lines,
    /** The log lines so far, each parsed. */
    logged: (): Array<Record<string, unknown>> =>
      lines.map((line) => JSON.parse(line) as Record<string, unknown>),
  }
}

/** Invites `email` to Acme as `role`. */
const invite = (mails: InvitationMails, email: string, role: TenantRole = CONTRACT_ROLES.member) =>
  mails.invite({
    invitation: INVITATION,
    email,
    organisation: 'Acme Robotics',
    key: KEY,
    role,
    token: TOKEN,
  })

/** The invitation mails queued so far: the sign-ups of the harness queue their own mails too. */
const queuedInvitations = async (outbox: Outbox) =>
  (await outbox.queued()).filter((queued) => queued.mail.template === 'invitation')

/** Waits until the log holds a line, the mail having gone nowhere. */
async function loggedLine(logged: () => Array<Record<string, unknown>>) {
  await expect.poll(() => logged().length).toBeGreaterThan(0)

  return logged()
}

describe('InvitationMails', () => {
  it('mails an email that has an account in the language its settings name', async () => {
    const { mails, outbox, identities, local } = await harness('en', 'en')

    await local.db.query(settingsLocaleStatement, { identity: identities.bob, locale: 'es' })
    invite(mails, BOB, CONTRACT_ROLES.admin)

    const mail = await outbox.next(BOB, 1)

    expect(mail.to).toBe(BOB)
    expect(mail.subject).toBe('Te invitaron a unirte a una organización en Perch')
    expect(mail.text).toContain('Acme Robotics')
    expect(mail.text).toContain('como administrador')
  })

  it("speaks the recipient's sign-up language until its settings name one, whatever the inviter reads", async () => {
    const { mails, outbox, identities } = await harness('en', 'es')

    invite(mails, BOB)

    expect((await outbox.next(BOB, 1)).subject).toBe(
      'Te invitaron a unirte a una organización en Perch',
    )
  })

  it("speaks the account's language over its organisation's default, and asks the organisation nothing", async () => {
    const { mails, outbox, asked } = await harness('en', 'en', { organisationLocale: 'es' })

    invite(mails, BOB)

    expect((await outbox.next(BOB, 1)).text).toContain('Hello,')
    expect(asked).toEqual([])
  })

  it("mails an email without an account in its organisation's default language, whatever the inviter reads", async () => {
    const { mails, outbox, identities, local, asked } = await harness('en', 'en', {
      organisationLocale: 'es',
    })

    await local.db.query(settingsLocaleStatement, { identity: identities.ann, locale: 'en' })
    invite(mails, CAROL)

    const mail = await outbox.next(CAROL)

    expect(mail.subject).toBe('Te invitaron a unirte a una organización en Perch')
    expect(mail.text).toContain('Hola:')
    expect(asked).toEqual([KEY])
  })

  it('mails an email without an account in English when its organisation names no default language, whatever the inviter reads', async () => {
    const { mails, outbox, identities, local } = await harness('es', 'en')

    await local.db.query(settingsLocaleStatement, { identity: identities.ann, locale: 'es' })
    invite(mails, CAROL)

    expect((await outbox.next(CAROL)).text).toContain('Hello,')
  })

  it('greets no one by name and names no inviter, whether or not the recipient has an account', async () => {
    const { mails, outbox, identities } = await harness('en', 'en')

    invite(mails, BOB)
    invite(mails, CAROL)

    for (const mail of [await outbox.next(BOB, 1), await outbox.next(CAROL)]) {
      expect(mail.text).toContain('Hello,')
      expect(mail.text).not.toContain('Ann')
      expect(mail.text).not.toContain('Bob')
    }
  })

  it('links to the invitation screen with the token', async () => {
    const { mails, outbox, identities } = await harness()

    invite(mails, CAROL)

    const mail = await outbox.next(CAROL)

    expect(mail.text).toContain(`${PUBLIC_URL}/invitation?token=${TOKEN}`)
    expect(mail.html).toContain(`${PUBLIC_URL}/invitation?token=${TOKEN}`)
    expect((await queuedInvitations(outbox)).at(-1)).toEqual(
      expect.objectContaining({
        check: { link: 'invitation', invitation: INVITATION, token: TOKEN },
      }),
    )
  })

  it('sends nothing when the recipient settings name a language the mails are not written in, and logs the code alone', async () => {
    const { mails, outbox, identities, logged } = await harness('en', 'en', {
      settingsAnswer: 'fr',
    })

    invite(mails, BOB)

    const lines = await loggedLine(logged)

    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({ code: 'mail:LOCALE_UNREADABLE' })
    expect(JSON.stringify(lines)).not.toContain(BOB)
    expect(JSON.stringify(lines)).not.toContain(TOKEN)
    expect(await outbox.to(BOB)).toHaveLength(1)
  })

  it('sends nothing when the recipient settings cannot be read, and logs the code alone', async () => {
    const { mails, outbox, identities, logged } = await harness('en', 'en', {
      failing: (text) => text.includes('FROM ONLY settings'),
    })

    invite(mails, BOB)

    const lines = await loggedLine(logged)

    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({ code: 'mail:LOCALE_UNREADABLE' })
    expect(JSON.stringify(lines)).not.toContain(BOB)
    expect(await outbox.to(BOB)).toHaveLength(1)
  })

  it('sends no mail in a guessed language when the account its email found cannot be read', async () => {
    const { mails, outbox, identities, logged } = await harness('en', 'es', {
      failing: (text) => text.includes("FROM ONLY type::record('identity'"),
    })

    invite(mails, BOB)

    const lines = await loggedLine(logged)

    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({ code: 'mail:SEND_FAILED' })
    expect(JSON.stringify(lines)).not.toContain(BOB)
    expect(await outbox.to(BOB)).toHaveLength(1)
  })

  it("sends nothing to an email without an account when its organisation's default language cannot be read, and logs the code alone", async () => {
    const { mails, outbox, logged } = await harness('en', 'en', {
      organisationLocale: 'unreadable',
    })

    invite(mails, CAROL)

    const lines = await loggedLine(logged)

    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({ code: 'mail:LOCALE_UNREADABLE' })
    expect(JSON.stringify(lines)).not.toContain(CAROL)
    expect(await outbox.to(CAROL)).toHaveLength(0)
  })

  it('sends nothing when the directory cannot say whose the email is, and logs the code alone', async () => {
    const { mails, outbox, identities, logged } = await harness('en', 'en', {
      failing: (text) => text.includes('FROM ONLY identity'),
    })

    invite(mails, CAROL)

    const lines = await loggedLine(logged)

    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({ code: 'mail:SEND_FAILED' })
    expect(JSON.stringify(lines)).not.toContain(CAROL)
    expect(await outbox.to(CAROL)).toHaveLength(0)
  })

  it('keeps a directory that throws at once from its caller, sends nothing and logs the code alone', async () => {
    const { mails, outbox, identities, logged } = await harness('en', 'en', {
      throwingAtOnce: true,
    })

    expect(invite(mails, BOB)).toBeUndefined()

    const lines = await loggedLine(logged)

    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({ code: 'mail:SEND_FAILED' })
    expect(JSON.stringify(lines)).not.toContain(BOB)
    expect(JSON.stringify(lines)).not.toContain(TOKEN)
    expect(await outbox.to(BOB)).toHaveLength(1)
  })

  it('logs a mail the directory did not queue by its code, naming no address or token', async () => {
    const { mails, outbox, logged } = await harness('en', 'en', { queuing: 'failing' })

    invite(mails, CAROL)

    const lines = await loggedLine(logged)

    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({ code: 'data:WRITE_FAILED' })
    expect(JSON.stringify(lines)).not.toContain(CAROL)
    expect(JSON.stringify(lines)).not.toContain(TOKEN)
    expect(await queuedInvitations(outbox)).toEqual([])
  })

  it('returns before the mail is queued, which here it never is', async () => {
    const { mails, outbox } = await harness('en', 'en', { queuing: new Promise(() => undefined) })

    expect(invite(mails, CAROL)).toBeUndefined()

    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(await queuedInvitations(outbox)).toEqual([])
  })

  it("holds a closing gateway until an invitation's organisation answered its default language and its mail was queued", async () => {
    let answer: (locale: Locale | undefined) => void = () => undefined
    const held = new Promise<Locale | undefined>((resolve) => {
      answer = resolve
    })
    const { mails, queue, asked, outbox } = await harness('en', 'en', { organisationLocale: held })
    let drained = false

    invite(mails, CAROL)

    const draining = queue.drained().then(() => {
      drained = true
    })

    await expect.poll(() => asked).toEqual([KEY])
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(drained).toBe(false)

    answer('es')
    await draining

    expect(await queuedInvitations(outbox)).toHaveLength(1)
  })

  it('lets a closing gateway close its directory once the started mails were queued', async () => {
    const { mails, queue, outbox, logged } = await harness('en', 'en')

    invite(mails, CAROL)
    await queue.drained()

    expect(await queuedInvitations(outbox)).toHaveLength(1)
    expect(logged()).toEqual([])
  })
})
