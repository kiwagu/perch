/**
 * The stand's SurrealDB for the worker's `test:db` specs: a namespace of their own with a
 * `directory` database and the worker's database user, the schema applied only when a spec asks,
 * by root, as the gateway applies it.
 */

import { connectLocalDb, type LocalDb, openLocalDb, runAsOperator } from '@workspace/data'
import { remoteEngines, wsRpcUrl } from '@workspace/data/engines/remote'
import { readSchema } from '@workspace/data/schema-files'

import setupStatement from './stand-setup.surql'
import teardownStatement from './stand-teardown.surql'

export const SPEC_NAMESPACE = 'worker_spec'
export const SPEC_DATABASE = 'directory'
/** The worker's user of the specs' database. */
export const WORKER_USER = {
  username: 'worker_spec_user',
  password: 'worker-spec-password',
} as const
/** The stands' SurrealDB root, as the mcproc manifest starts them. */
const ROOT = { username: 'root', password: 'root' } as const

export function standUrl(): string {
  const url = process.env['SURREAL_URL']

  if (url === undefined) {
    throw new Error('SURREAL_URL names the stand: run these specs through bun run test:db')
  }

  return wsRpcUrl(url)
}

/** Makes the namespace, its database and the worker's user afresh, without the schema. */
export async function makeStand(): Promise<void> {
  ;(
    await runAsOperator(
      { engines: remoteEngines(), url: standUrl(), credentials: ROOT },
      setupStatement,
    )
  )._unsafeUnwrap()
}

/** Applies the directory schema as root, as the gateway does when it opens; the database stays open. */
export async function applyDirectorySchema(): Promise<LocalDb> {
  return (
    await openLocalDb({
      engines: remoteEngines(),
      url: standUrl(),
      namespace: SPEC_NAMESPACE,
      database: SPEC_DATABASE,
      schema: readSchema('directory'),
      credentials: ROOT,
    })
  )._unsafeUnwrap()
}

/** A connection as the worker's database user, without the schema step. */
export async function connectAsWorker(): Promise<LocalDb> {
  return (
    await connectLocalDb({
      engines: remoteEngines(),
      url: standUrl(),
      namespace: SPEC_NAMESPACE,
      database: SPEC_DATABASE,
      credentials: { ...WORKER_USER, namespace: SPEC_NAMESPACE, database: SPEC_DATABASE },
    })
  )._unsafeUnwrap()
}

/** Removes the namespace. */
export async function removeStand(): Promise<void> {
  ;(
    await runAsOperator(
      { engines: remoteEngines(), url: standUrl(), credentials: ROOT },
      teardownStatement,
    )
  )._unsafeUnwrap()
}
