import { describe, expect, it } from 'vitest'

import { workerConfig } from './config'

const ENV = {
  SURREAL_URL: 'ws://127.0.0.1:8000/rpc',
  WORKER_SURREAL_USER: 'worker',
  WORKER_SURREAL_PASS: 'worker-pass',
  WORKER_SMTP_URL: 'smtp://127.0.0.1:1025',
  WORKER_MAIL_FROM: 'Perch <no-reply@example.test>',
}

describe('workerConfig', () => {
  it('takes the database endpoint and the worker’s database user', () => {
    expect(workerConfig.parse(ENV)).toEqual(ENV)
  })

  it('refuses an HTTP endpoint: the worker holds one WebSocket', () => {
    const parsed = workerConfig.safeParse({ ...ENV, SURREAL_URL: 'http://127.0.0.1:8000' })

    expect(parsed.error?.issues.map((issue) => issue.path.join('.'))).toEqual(['SURREAL_URL'])
  })

  it('refuses a missing user, naming the variable and not the password', () => {
    const parsed = workerConfig.safeParse({ ...ENV, WORKER_SURREAL_USER: undefined })
    const text = JSON.stringify(parsed.error?.issues)

    expect(parsed.error?.issues.map((issue) => issue.path.join('.'))).toEqual([
      'WORKER_SURREAL_USER',
    ])
    expect(text).not.toContain('worker-pass')
  })
})

describe('workerConfig.WORKER_SMTP_URL', () => {
  it('is required', () => {
    const { WORKER_SMTP_URL: _missing, ...partial } = ENV

    expect(
      workerConfig.safeParse(partial).error?.issues.map((issue) => issue.path.join('.')),
    ).toEqual(['WORKER_SMTP_URL'])
  })

  it('takes smtp:// and smtps:// with credentials, and refuses http:// without naming the value', () => {
    expect(
      workerConfig.safeParse({
        ...ENV,
        WORKER_SMTP_URL: 'smtps://user:secret@smtp.example.test:465',
      }).success,
    ).toBe(true)

    const refused = workerConfig.safeParse({
      ...ENV,
      WORKER_SMTP_URL: 'http://secret@smtp.example.test',
    })

    expect(refused.error?.issues.map((issue) => [issue.path.join('.'), issue.message])).toEqual([
      ['WORKER_SMTP_URL', 'must be the smtp:// or smtps:// address of the mail server'],
    ])
  })

  // The mail library reads a query parameter as an option of its transport, over the gateway's
  // own (its waits, its logger: `?logger=true` would log every address).
  it.each([
    ['a query string', 'smtp://127.0.0.1:1025?logger=true'],
    ['an empty query string', 'smtps://user:secret@smtp.example.test:465?'],
    ['a fragment', 'smtp://127.0.0.1:1025#secret'],
    ['an empty fragment', 'smtp://127.0.0.1:1025#'],
  ])('refuses an address with %s, without naming the value', (_label, url) => {
    const refused = workerConfig.safeParse({ ...ENV, WORKER_SMTP_URL: url })

    expect(refused.error?.issues.map((issue) => [issue.path.join('.'), issue.message])).toEqual([
      [
        'WORKER_SMTP_URL',
        'must carry no query string or fragment: the mail library reads them as its options',
      ],
    ])
  })

  // The URL standard keeps the host of an smtp:// address opaque, so a NUL byte written %00 or an
  // escaped slash passes it; the mail library reads that host the way a web address's host is
  // read and refuses it with an error that carries the whole address, the password with it.
  it.each([
    ['a NUL byte', 'smtp://user:secret@bad%00.example.test:587'],
    ['an escaped space', 'smtps://user:secret@bad%20x.example.test:465'],
    ['an escaped slash', 'smtp://bad%2F.example.test:25'],
    ['a broken escape', 'smtp://b%zzd.example.test:25'],
    ['a label that is not an international name', 'smtp://xn--a.example.test:25'],
    ['an IPv4 address out of range', 'smtp://999.1.1.1:25'],
  ])('refuses a host with %s, naming the rule and not the value', (_label, url) => {
    const refused = workerConfig.safeParse({ ...ENV, WORKER_SMTP_URL: url })

    expect(refused.error?.issues.map((issue) => [issue.path.join('.'), issue.message])).toEqual([
      ['WORKER_SMTP_URL', 'must name the mail server by a domain name or an IP address'],
    ])
    expect(JSON.stringify(refused.error?.issues)).not.toContain('secret')
  })

  it('takes a host by a domain name, an international one, or an IP address', () => {
    for (const url of [
      'smtp://mail.example.test:25',
      'smtps://user:secret@münchen.example:465',
      'smtp://127.0.0.1:1025',
      'smtp://[::1]:1025',
    ]) {
      expect(workerConfig.safeParse({ ...ENV, WORKER_SMTP_URL: url }).success).toBe(true)
    }
  })
})

describe('workerConfig.WORKER_MAIL_FROM', () => {
  it('takes an address with or without a name, and refuses anything else', () => {
    for (const from of ['Perch <no-reply@example.test>', 'no-reply@example.test']) {
      expect(workerConfig.safeParse({ ...ENV, WORKER_MAIL_FROM: from }).success).toBe(true)
    }

    for (const from of ['Perch', 'Perch <no-reply>', '']) {
      expect(workerConfig.safeParse({ ...ENV, WORKER_MAIL_FROM: from }).success).toBe(false)
    }
  })

  it('is required', () => {
    const { WORKER_MAIL_FROM: _missing, ...partial } = ENV

    expect(
      workerConfig.safeParse(partial).error?.issues.map((issue) => issue.path.join('.')),
    ).toEqual(['WORKER_MAIL_FROM'])
  })
})
