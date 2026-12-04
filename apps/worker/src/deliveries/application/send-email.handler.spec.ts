import { errAsync, okAsync, type ResultAsync } from 'neverthrow'
import { describe, expect, it } from 'vitest'

import { dataError } from '@workspace/data'
import { renderAccountMail } from '@workspace/email'
import { identityIdFactory } from '@workspace/ids'
import { JOB_CODES, jobIdFromKey } from '@workspace/jobs'
import { createLogger } from '@workspace/logger'
import {
  type LinkCheck,
  type LinkState,
  SEND_EMAIL,
  type SendEmailPayload,
} from '@workspace/notifications'

import type { MailError, MailPort } from '../../mail'
import { Outbox } from '../../mail/__fixtures__/outbox'

import type { LinkStates } from './link-states.port'
import { sendEmail } from './send-email.handler'

const NOW = Date.parse('2026-12-04T10:00:00Z')
const clock = { now: () => NOW, schedule: () => () => undefined }
const identity = identityIdFactory.create()
const LINK = 'https://front.example.test/user/confirm-email?token=t0k3n'
const context = (signal = new AbortController().signal) => ({
  signal,
  job: { id: jobIdFromKey('a job'), failures: 0, expiries: 0 },
})

const confirm: SendEmailPayload = {
  mail: {
    template: 'confirm-email',
    to: 'new@example.test',
    name: 'Ada',
    locale: 'en',
  },
  link: LINK,
  check: { link: 'confirm-email', identity, jti: 'j1' },
  identity,
}

/** Link states that answer `state` for every check, and remember the checks they read. */
function states(state: LinkState | 'failing'): LinkStates & { readonly checks: LinkCheck[] } {
  const checks: LinkCheck[] = []

  return {
    checks,
    read: (check): ResultAsync<LinkState, ReturnType<typeof dataError>> => {
      checks.push(check)

      return state === 'failing'
        ? errAsync(dataError('data:QUERY_FAILED', 'the link could not be read'))
        : okAsync(state)
    },
  }
}

const live: LinkState = {
  link: 'confirm-email',
  row: { value: 'j1', expiresAt: NOW + 60_000 },
}

/** A logger whose lines are kept, parsed, for the spec to read. */
function logged() {
  const lines: Array<Record<string, unknown>> = []
  const log = createLogger('send-email-spec', {
    level: 'debug',
    format: 'json',
    destination: { write: (line) => lines.push(JSON.parse(line) as Record<string, unknown>) },
  })

  return Object.assign(log, { lines })
}

const handler = (mail: MailPort, links: LinkStates, log = logged()) =>
  sendEmail({ mail, links, clock, log })

describe('sendEmail, the handler of send.email', () => {
  it('runs the kind send.email and clears its link and its check when it finishes', () => {
    const { kind, tokens } = handler(new Outbox(), states(live))

    expect(kind).toBe(SEND_EMAIL)
    expect(tokens).toEqual(['link', 'check'])
  })

  it('sends a mail whose link is live, as the account mail renders it', async () => {
    const outbox = new Outbox()
    const links = states(live)

    expect((await handler(outbox, links).run(confirm, context())).isOk()).toBe(true)
    expect(links.checks).toEqual([confirm.check])
    expect(outbox.sent).toEqual([(await renderAccountMail(confirm.mail, LINK))._unsafeUnwrap()])
  })

  it('sends nothing for a dead link, ends the job and logs link-dead with no address or link', async () => {
    const outbox = new Outbox()
    const log = logged()
    const dead: LinkState = { link: 'confirm-email', row: undefined }

    expect(
      (await handler(outbox, states(dead), log).run(confirm, context()))._unsafeUnwrap(),
    ).toEqual({})
    expect(outbox.sent).toEqual([])
    expect(log.lines).toHaveLength(1)
    expect(log.lines[0]).toMatchObject({ code: 'link-dead', template: 'confirm-email' })
    expect(JSON.stringify(log.lines)).not.toMatch(/new@example|t0k3n|Ada/)
  })

  it('sends a notice with no check', async () => {
    const outbox = new Outbox()
    const links = states('failing')
    const notice: SendEmailPayload = {
      mail: {
        template: 'account-deleted',
        to: 'old@example.test',
        name: 'Ada',
        locale: 'es',
      },
    }

    expect((await handler(outbox, links).run(notice, context())).isOk()).toBe(true)
    expect(links.checks).toEqual([])
    expect(outbox.sent).toHaveLength(1)
  })

  it('fails to be retried when the link could not be read, sending nothing', async () => {
    const outbox = new Outbox()
    const failed = await handler(outbox, states('failing')).run(confirm, context())

    expect(failed._unsafeUnwrapErr()).toEqual({
      code: 'data:QUERY_FAILED',
      terminal: false,
    })
    expect(outbox.sent).toEqual([])
  })

  it('gives up at once on a mail that cannot be written', async () => {
    const outbox = new Outbox()
    const foreign = { ...confirm, mail: { ...confirm.mail, locale: 'xx' } }
    const failed = await handler(outbox, states(live)).run(foreign, context())

    expect(failed._unsafeUnwrapErr()).toEqual({
      code: 'mail:LOCALE_UNSUPPORTED',
      terminal: true,
    })
    expect(outbox.sent).toEqual([])
  })

  it('fails to be retried when the mail server does not take the mail', async () => {
    const refusing: MailPort = {
      send: () =>
        errAsync<void, MailError>({
          code: 'mail:SEND_FAILED',
          message: 'refused',
        }),
    }
    const failed = await handler(refusing, states(live)).run(confirm, context())

    expect(failed._unsafeUnwrapErr()).toEqual({
      code: 'mail:SEND_FAILED',
      terminal: false,
    })
  })

  it('sends nothing once its signal was aborted', async () => {
    const outbox = new Outbox()
    const stop = new AbortController()

    stop.abort()

    const failed = await handler(outbox, states(live)).run(confirm, context(stop.signal))

    expect(failed._unsafeUnwrapErr()).toEqual({
      code: JOB_CODES.aborted,
      terminal: false,
    })
    expect(outbox.sent).toEqual([])
  })
})
