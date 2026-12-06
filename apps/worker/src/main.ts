/**
 * The worker process behind `index.ts`: reads its configuration from the environment, opens the
 * directory as the worker's own database user and runs the background jobs until it is told to
 * stop.
 */

import { DIRECTORY, NAMESPACE } from '@workspace/data'
import { remoteEngines } from '@workspace/data/engines/remote'
import { createLogger } from '@workspace/logger'
import { systemClock } from '@workspace/replica'

import { createWorkerRoot } from './composition/root'
import { workerConfig } from './config'

export async function main(env: Readonly<Record<string, string | undefined>>): Promise<void> {
  const log = createLogger('worker')
  const parsed = workerConfig.safeParse(env)

  if (!parsed.success) {
    // An issue names the variable and the rule it breaks, never the value it holds.
    const issues = parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`)

    log.fatal({ issues }, 'the worker configuration is invalid')
    process.exit(1)
  }

  const config = parsed.data

  // The driver keeps trying a database it cannot reach, so the worker waits for it here.
  log.info({ namespace: NAMESPACE, database: DIRECTORY }, 'worker opening its database')

  const root = await createWorkerRoot({
    engines: remoteEngines(),
    url: config.SURREAL_URL,
    credentials: { username: config.WORKER_SURREAL_USER, password: config.WORKER_SURREAL_PASS },
    namespace: NAMESPACE,
    database: DIRECTORY,
    clock: systemClock,
    log,
  })

  if (root.isErr()) {
    const { code, message, cause } = root.error

    log.fatal({ code, cause: cause instanceof Error ? cause.message : undefined }, message)
    process.exit(1)
  }

  const stop = async (signal: NodeJS.Signals): Promise<void> => {
    log.info({ signal }, 'worker stopping')
    await root.value.close()
    process.exit(0)
  }

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => void stop(signal))
  }

  await root.value.start()
}
