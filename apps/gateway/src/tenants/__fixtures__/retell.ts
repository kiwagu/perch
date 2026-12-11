/**
 * What the specs of a failed tell share. `specRetell` is what the re-tells of a spec's
 * `Organisations` run on: a manual clock a test moves past the delays, the middle of the jitter
 * (so the first re-tell is due after one second), and a log that drops every line, each replaced
 * by what the spec names. `readFailingAfter` is the directory hook that fails a tell the way the
 * specs do: the read of memberships that follows a change's directory statement fails once (or
 * as many times as asked), so the change itself is written. `organisationsRetelling` builds organisations over a gateway
 * root's directory with that hook, for the route specs.
 */

import { expect, vi } from 'vitest'

import { interceptQueries } from '@workspace/data/testing'
import type { IdentityId } from '@workspace/ids'
import { manualClock } from '@workspace/replica/testing'

import type { GatewayRoot } from '../../composition/root'
import { MembershipTurns, Organisations, type RetellOptions } from '../organisations'
import membershipsOfStatement from '../surql/memberships-of.surql'

import { type BareMembership, bareOf } from './bare-memberships'
import { specInvitations } from './invitations'
import { noMembershipRows } from './no-rows'

export function specRetell(overrides: Partial<RetellOptions> = {}): RetellOptions {
  return {
    clock: manualClock(),
    random: () => 0.5,
    log: { error: () => {} },
    ...overrides,
  }
}

/**
 * A hook over the directory's statements that fails the `count` reads of memberships following
 * `statement`, the first of them the one the change's tell makes right after its commit.
 */
export function readFailingAfter(statement: string, count = 1): (text: string) => void {
  let left = 0

  return (text) => {
    if (text === statement) {
      left = count
    } else if (left > 0 && text === membershipsOfStatement) {
      left -= 1
      throw new Error('the directory went away for a moment')
    }
  }
}

/**
 * Organisations over the root's directory, databases, connections and hub, whose read of
 * memberships fails once after `statement`, with what their listener heard (`heard`) and
 * `retold()`, which moves their re-tells past the first delay and waits for the next list heard.
 */
export function organisationsRetelling(root: GatewayRoot, statement: string) {
  const clock = manualClock()
  const heard: Array<readonly [IdentityId, readonly BareMembership[]]> = []
  const organisations = new Organisations({
    directory: interceptQueries(root.local, readFailingAfter(statement)),
    databases: root.databases,
    revoke: (identity, region) => root.connections.revoke(identity, region),
    rerole: (identity, region, role) => root.connections.rerole(identity, region, role),
    hub: root.hub,
    turns: new MembershipTurns(),
    rows: noMembershipRows,
    invitations: specInvitations(root.local),
    retell: specRetell({ clock }),
  })

  organisations.onChange(async (identity, list) => {
    heard.push([identity, bareOf(list)])
  })

  const retold = async () => {
    const before = heard.length

    await clock.advance(1_200)
    await vi.waitFor(
      () => {
        expect(heard.length).toBe(before + 1)
      },
      { timeout: 5_000, interval: 1 },
    )
  }

  return { organisations, heard, retold }
}
