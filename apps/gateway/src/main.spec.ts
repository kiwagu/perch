import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

/** The gateway's package: its process starts from `src/index.ts` there. */
const GATEWAY = join(import.meta.dirname, '..')

/** An environment the gateway parses, but whose database it never reaches. */
const ENV = {
  GATEWAY_PORT: '1',
  SURREAL_URL: 'ws://127.0.0.1:1/rpc',
  GATEWAY_SURREAL_USER: 'gateway',
  GATEWAY_SURREAL_PASS: 'gateway-pass',
  GATEWAY_AUTH_SECRET: 'stand-only-auth-secret-not-for-any-deployment-0123456789abcdef',
  GATEWAY_PUBLIC_URL: 'https://localhost:5443',
}

/**
 * Starts the gateway's process with `env` and reads what it logs until a line says `until` (or the
 * process ends), then stops it.
 */
async function startedUntil(
  env: Readonly<Record<string, string>>,
  until: string,
): Promise<{ readonly lines: Array<{ readonly level: number; readonly msg: string }> }> {
  const child = Bun.spawn([process.execPath, 'src/index.ts'], {
    cwd: GATEWAY,
    env,
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const lines: Array<{ readonly level: number; readonly msg: string }> = []
  const decoder = new TextDecoder()
  let rest = ''

  for await (const chunk of child.stdout) {
    rest += decoder.decode(chunk)

    const complete = rest.split('\n')

    rest = complete.pop() ?? ''

    for (const line of complete.filter((each) => each.startsWith('{'))) {
      lines.push(JSON.parse(line) as { readonly level: number; readonly msg: string })
    }

    if (lines.some((line) => line.msg === until)) {
      break
    }
  }

  child.kill()
  await child.exited

  return { lines }
}

describe('the gateway process', () => {
  it('starts with no mail server: it reads no SMTP setting and checks none, and goes on to its database', async () => {
    const { lines } = await startedUntil(ENV, 'gateway opening its database')

    expect(lines.filter((line) => line.level >= 50)).toEqual([])
    expect(lines.map((line) => line.msg)).toContain('gateway opening its database')
  }, 30_000)
})
