/**
 * Who reads the page, as a settled report tells it (`SettledState['reader']`): the signed-in
 * account's id, the form a row's owner field holds it in; every role the device holds; and its
 * role in the organisation current, whose rows the page shows, none when it belongs to none. No
 * reader while nobody is signed in.
 */

import { useCallback, useRef, useSyncExternalStore } from 'react'

import type { SettledState } from '@workspace/ui-contract/anchors'

import { heldBy, type RolesSource } from './held-roles'
import type { SessionPort } from './session.port'

export type SettledReader = NonNullable<SettledState['reader']>

/** What of the session the reader is read from, and the changes it is read again on. */
export type ReaderSource = RolesSource &
  Pick<SessionPort, 'subscribe' | 'onRoles' | 'subscribeMemberships'>

/** The reader of a device by its session now; none without a session or while nobody is signed in. */
export function readerOf(session: RolesSource | undefined): SettledReader | undefined {
  const account = session?.current()

  if (session === undefined || account === undefined) {
    return undefined
  }

  const tenant = session.currentTenant()

  return {
    id: account.id,
    roles: [...heldBy(session)],
    organisationRoles: tenant === undefined ? [] : [tenant.role],
  }
}

/**
 * The reader of `session`, kept current: a sign-in or a sign-out, the platform roles read anew,
 * another organisation or another role in it each give it anew; an equal reader keeps its object.
 * None while `session` is undefined (the frame before the services start).
 */
export function useSettledReader(session: ReaderSource | undefined): SettledReader | undefined {
  const last = useRef<{ readonly key: string; readonly reader: SettledReader | undefined }>({
    key: 'null',
    reader: undefined,
  })
  const subscribe = useCallback(
    (onChange: () => void) => {
      const stops =
        session === undefined
          ? []
          : [
              session.subscribe(onChange),
              session.onRoles(onChange),
              session.subscribeMemberships(onChange),
            ]

      return () => {
        for (const stop of stops) {
          stop()
        }
      }
    },
    [session],
  )
  const snapshot = useCallback(() => {
    const reader = readerOf(session)
    const key = JSON.stringify(reader ?? null)

    if (key !== last.current.key) {
      last.current = { key, reader }
    }

    return last.current.reader
  }, [session])

  return useSyncExternalStore(subscribe, snapshot)
}
