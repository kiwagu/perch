import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

/** The worker's package: its process starts from `src/index.ts` there. */
const WORKER = join(import.meta.dirname, '..')

/** An environment the worker parses, but whose database and mail server it never reaches. */
const ENV = {
  SURREAL_URL: 'ws://127.0.0.1:1/rpc',
  WORKER_SURREAL_USER: 'worker',
  WORKER_SURREAL_PASS: 'secret-worker-pass',
  WORKER_SMTP_URL: 'smtp://127.0.0.1:1',
  WORKER_MAIL_FROM: 'Perch <no-reply@example.test>',
}

interface Ended {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
}

/** Starts the worker's process with `env` and waits for it to end. */
async function started(env: Readonly<Record<string, string>>): Promise<Ended> {
  const child = Bun.spawn([process.execPath, 'src/index.ts'], {
    cwd: WORKER,
    env,
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])

  return { code, stdout, stderr }
}

/** The JSON lines the worker logged, parsed. */
function linesOf(stdout: string): Array<{ readonly level: number; readonly msg: string }> {
  return stdout
    .split('\n')
    .filter((line) => line.startsWith('{'))
    .map((line) => JSON.parse(line) as { readonly level: number; readonly msg: string })
}

/** The JSON lines the worker logged at level fatal. */
const fatalsOf = (stdout: string): unknown[] => linesOf(stdout).filter((line) => line.level === 60)

describe('the worker process', () => {
  it('refuses an invalid environment with exit code 1, naming the variable, never its value', async () => {
    const { code, stdout, stderr } = await started({ ...ENV, SURREAL_URL: 'http://127.0.0.1:1' })

    expect(code).toBe(1)
    expect(stdout).toContain('SURREAL_URL')
    expect(`${stdout}${stderr}`).not.toContain('secret-worker-pass')
  })

  // The mail library refuses a host the URL standard takes for an opaque one (a NUL byte, written
  // %00), and its error carries the whole URL, the server's password with it. The configuration
  // refuses such a host first, naming the variable; the mailer's own refusal, `mail:URL_INVALID`,
  // stays behind it (`mail/smtp-mailer.spec.ts`).
  it('refuses an SMTP address the mail library cannot use with exit code 1, never with the address', async () => {
    const marker = `marker-${crypto.randomUUID()}`
    const { code, stdout, stderr } = await started({
      ...ENV,
      WORKER_SMTP_URL: `smtp://${marker}-user:${marker}-pass@bad%00.example.test:587`,
    })

    expect(code).toBe(1)
    expect(`${stdout}${stderr}`).not.toContain(marker)
    expect(`${stdout}${stderr}`).not.toContain('bad%00')
    expect(fatalsOf(stdout)).toStrictEqual([
      expect.objectContaining({
        msg: 'the worker configuration is invalid',
        issues: ['WORKER_SMTP_URL: must name the mail server by a domain name or an IP address'],
      }),
    ])
  }, 30_000)

  it('does not start without a mail server that answers, before it opens its database', async () => {
    const { code, stdout } = await started(ENV)

    expect(code).toBe(1)
    expect(fatalsOf(stdout)).toStrictEqual([expect.objectContaining({ code: 'mail:UNREACHABLE' })])
    expect(linesOf(stdout).map((line) => line.msg)).not.toContain('worker opening its database')
  }, 30_000)
})
