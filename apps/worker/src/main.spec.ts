import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

/** The worker's package: its process starts from `src/index.ts` there. */
const WORKER = join(import.meta.dirname, '..')

describe('the worker process', () => {
  it('refuses an invalid environment with exit code 1, naming the variable, never its value', async () => {
    const child = Bun.spawn([process.execPath, 'src/index.ts'], {
      cwd: WORKER,
      env: {
        SURREAL_URL: 'http://127.0.0.1:1',
        WORKER_SURREAL_USER: 'worker',
        WORKER_SURREAL_PASS: 'secret-worker-pass',
      },
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ])

    expect(code).toBe(1)
    expect(stdout).toContain('SURREAL_URL')
    expect(`${stdout}${stderr}`).not.toContain('secret-worker-pass')
  })
})
