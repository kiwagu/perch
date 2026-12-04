/**
 * The stand's SurrealDB for the jobs package's `test:db` specs: a namespace of their own, made
 * afresh with the `directory` schema applied by its root (as the gateway applies it), and
 * connections as a user of that database alone, with the worker's role.
 */

import { connectLocalDb, type LocalDb, openLocalDb, runAsOperator } from '@workspace/data'
import { remoteEngines, wsRpcUrl } from '@workspace/data/engines/remote'
import { readSchema } from '@workspace/data/schema-files'

import setupStatement from './stand-setup.surql'
import teardownStatement from './stand-teardown.surql'

const NAMESPACE = 'jobs_spec'
const DATABASE = 'directory'
/** The stands' SurrealDB root, as the mcproc manifest starts them. */
const ROOT = { username: 'root', password: 'root' } as const
const USER = { username: 'jobs_worker', password: 'jobs-spec-password' } as const

function standUrl(): string {
  const url = process.env['SURREAL_URL']

  if (url === undefined) {
    throw new Error('SURREAL_URL names the stand: run these specs through bun run test:db')
  }

  return wsRpcUrl(url)
}

/** Makes the namespace afresh and opens its database as root, with the schema applied. */
export async function openStand(): Promise<LocalDb> {
  const url = standUrl()

  ;(
    await runAsOperator({ engines: remoteEngines(), url, credentials: ROOT }, setupStatement)
  )._unsafeUnwrap()

  return (
    await openLocalDb({
      engines: remoteEngines(),
      url,
      namespace: NAMESPACE,
      database: DATABASE,
      schema: readSchema('directory'),
      credentials: ROOT,
    })
  )._unsafeUnwrap()
}

/** A connection as the database's user with the worker's role, without the schema step. */
export async function connectAsWorker(): Promise<LocalDb> {
  return (
    await connectLocalDb({
      engines: remoteEngines(),
      url: standUrl(),
      namespace: NAMESPACE,
      database: DATABASE,
      credentials: { ...USER, namespace: NAMESPACE, database: DATABASE },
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
