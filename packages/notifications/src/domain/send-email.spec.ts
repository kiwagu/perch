import { describe, expect, it } from 'vitest'

import { identityIdFactory } from '@workspace/ids'

import { SEND_EMAIL } from './send-email'

const identity = identityIdFactory.create()
const person = { to: 'ada@example.test', name: 'Ada', locale: 'en' }
const LINK = 'https://front.example.test/x?token=t'

describe('SEND_EMAIL', () => {
  it('is the lower layer’s kind: send.email', () => {
    expect(SEND_EMAIL.name).toBe('send.email')
  })

  it('takes a link mail with its link and the check of its own link', () => {
    const payload = {
      mail: { template: 'confirm-email', ...person },
      link: LINK,
      check: { link: 'confirm-email', identity, jti: 'j' },
      identity,
    }

    expect(SEND_EMAIL.payload.safeParse(payload).success).toBe(true)
  })

  it('takes a notice that links nowhere with no link and no check', () => {
    const payload = { mail: { template: 'account-deleted', ...person } }

    expect(SEND_EMAIL.payload.safeParse(payload).success).toBe(true)
  })

  it('takes the notices that link to asking for a password with a link and no check', () => {
    const payload = {
      mail: { template: 'password-changed', ...person },
      link: LINK,
      identity,
    }

    expect(SEND_EMAIL.payload.safeParse(payload).success).toBe(true)
  })

  it('refuses a link mail without its link or its check, or with another link’s check', () => {
    const mail = { template: 'reset-password', ...person }
    const check = { link: 'reset-password', identity, token: 't' }

    expect(SEND_EMAIL.payload.safeParse({ mail, check }).success).toBe(false)
    expect(SEND_EMAIL.payload.safeParse({ mail, link: LINK }).success).toBe(false)
    expect(
      SEND_EMAIL.payload.safeParse({
        mail,
        link: LINK,
        check: { link: 'delete-account', identity, jti: 'j' },
      }).success,
    ).toBe(false)
  })

  it('refuses a notice with a check, and a notice that links nowhere given a link', () => {
    expect(
      SEND_EMAIL.payload.safeParse({
        mail: { template: 'password-changed', ...person },
        link: LINK,
        check: { link: 'reset-password', identity, token: 't' },
      }).success,
    ).toBe(false)
    expect(
      SEND_EMAIL.payload.safeParse({
        mail: { template: 'email-changed', ...person },
        link: LINK,
      }).success,
    ).toBe(false)
  })
})
