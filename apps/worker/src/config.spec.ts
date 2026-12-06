import { describe, expect, it } from 'vitest'

import { workerConfig } from './config'

const ENV = {
  SURREAL_URL: 'ws://127.0.0.1:8000/rpc',
  WORKER_SURREAL_USER: 'worker',
  WORKER_SURREAL_PASS: 'worker-pass',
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
