import { describe, expect, it } from 'bun:test'

import { loggedLine } from './logged-line'

/** A line of `mcproc --json logs`, its text as pm2 stamped it. */
const entry = (text: string): string =>
  JSON.stringify({
    app: 'worker-e2e',
    host: 'local',
    stream: 'out',
    time: '2026-12-04T14:15:38.241',
    text,
  })

const READY = '{"level":30,"module":"worker","kinds":["jobs.purge"],"msg":"worker ready"}'

describe('loggedLine', () => {
  it('finds a JSON log line whose message is the one asked for', () => {
    const output = [
      entry(
        '2026-12-04T14:15:23.167: {"level":30,"module":"worker","msg":"worker opening its database"}',
      ),
      entry(`2026-12-04T14:15:38.241: ${READY}`),
    ].join('\n')

    expect(loggedLine(output, 'worker ready')).toBe(true)
  })

  it('finds nothing in lines with another message, or that only mention it', () => {
    const output = [
      entry(
        '2026-12-04T14:15:23.228: {"level":40,"code":"jobs:SCHEMA_PENDING","msg":"waiting for the job table"}',
      ),
      entry('stand-operator: not the worker ready line'),
      'not json at all',
      '',
    ].join('\n')

    expect(loggedLine(output, 'worker ready')).toBe(false)
  })
})
