/**
 * The second factor of a probe's target, for `accounts.remove-two-factor`: an operator resets only
 * a factor that is on and that its card showed, so the target turns one on through the gateway's
 * own routes (its enable and the confirmation of a code of the key), and the valid value of the
 * action's `factor` is the key of the two-factor row the card reads.
 */

import { z } from '@workspace/zod'

import { codeOf, keyOf } from '../auth/__fixtures__/second-factor'

import type { Account, Stand } from './stand'

const started = z.object({ uri: z.string().min(1), enrolment: z.string().min(1) })

/** Turns `target`'s second factor on, and answers the key of its row as the action's `factor`. */
export async function factorOf(
  stand: Stand,
  target: Account,
): Promise<Readonly<Record<string, string>>> {
  const enabled = await stand.ask({
    method: 'POST',
    path: '/two-factor/enable',
    as: target,
    body: { password: target.password },
  })

  if (enabled.status !== 200) {
    throw new Error(`the target's second factor did not start: ${enabled.status}`)
  }

  const { uri, enrolment } = started.parse(enabled.body)
  const confirmed = await stand.ask({
    method: 'POST',
    path: '/two-factor/confirm',
    as: target,
    body: { code: await codeOf(keyOf(uri)), enrolment },
  })

  if (confirmed.status !== 204) {
    throw new Error(`the target's second factor did not turn on: ${confirmed.status}`)
  }

  return { factor: enrolment }
}
