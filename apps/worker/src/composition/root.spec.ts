import { afterEach, describe, expect, it } from 'vitest'

import { nodeEngines } from '@workspace/data/engines/node'
import { createLogger } from '@workspace/logger'
import { manualClock } from '@workspace/replica/testing'

import { createWorkerRoot, type WorkerRoot } from './root'

const roots: WorkerRoot[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => root.close()))
})

describe('the worker root', () => {
  it('waits on a database without the job table, logging jobs:SCHEMA_PENDING every five seconds, until it is closed', async () => {
    const clock = manualClock(Date.UTC(2026, 11, 4, 10))
    const lines: string[] = []
    const log = createLogger('worker-spec', {
      level: 'debug',
      format: 'json',
      destination: { write: (line) => lines.push(line) },
    })
    const root = (
      await createWorkerRoot({
        engines: nodeEngines(),
        url: 'mem://',
        namespace: 'app',
        database: 'directory',
        clock,
        log,
      })
    )._unsafeUnwrap()
    const pending = () => lines.filter((line) => line.includes('jobs:SCHEMA_PENDING')).length

    roots.push(root)

    const started = root.start()

    for (let round = 0; round < 200 && pending() < 1; round++) {
      await new Promise((resolve) => setTimeout(resolve, 5))
    }

    await clock.advance(5_000)

    for (let round = 0; round < 200 && pending() < 2; round++) {
      await new Promise((resolve) => setTimeout(resolve, 5))
    }

    expect(pending()).toBe(2)
    expect(lines.some((line) => line.includes('worker ready'))).toBe(false)

    await root.close()

    expect(await started).toBe('closed')
  })
})
