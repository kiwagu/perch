import { CONTRACT_VALUES } from '@workspace/kernel'
import { CLOSE } from '@workspace/replica/protocol'
import { z } from '@workspace/zod'

import { readBody } from '../../read-body'
import { errorAnswer, refusalAnswer } from '../console-refusal'

import { accountOf, actionDone, isOwnAccount } from './account-action'
import type { Handler } from './operator-caller'
import type { ConsoleRoutesOptions } from './options'

const { minLength: ID_MIN, maxLength: ID_MAX } = CONTRACT_VALUES.id

/**
 * What an operator sends to reset an account's second factor: the factor its card showed, a text
 * within the `id` value's bounds. One of another form names no factor of the account, which the
 * reset then answers as another one.
 */
const resetBody = z.object({ factor: z.string().min(ID_MIN).max(ID_MAX) })

/**
 * The console's reset of an account's second factor, for an operator, on the account the path's id
 * names (an id of another form names none: 404 `account-gone`), with the body `{ factor }`, the key
 * of the two-factor row the card showed when its button was pressed, within the `id` value's bounds
 * (else 400 `bad-request`). The
 * operator's own account is refused 409 `own-account` before its turn is asked for and before
 * anything is written (its own settings turn its factor off). In the account's turn (`turns`, by
 * its identity's key), one step of the directory (`AccountTwoFactors.reset`) judges that the
 * factor is on and is still `factor`, and only then turns it off, removes every passkey and
 * pending registration of one, ends the pending two-factor challenges and every session of the
 * account not ended already (a live one `revoked`, an expired one at its expiry): a factor that is
 * off, or off and on anew, answers 409 `two-factor-changed`
 * with nothing changed and nothing sent, an account gone meanwhile 404 `account-gone`. Once the
 * reset committed, still in the turn, every socket the account held when the reset began and
 * every socket of a session it ended close with 4001 (`CLOSE.revoked`), as after a sign-out
 * everywhere, and the notice starts to its email in its language; it answers 204.
 */
export function twoFactorHandler(options: ConsoleRoutesOptions) {
  const failed = errorAnswer(options.onFailure)

  return (id: string): Handler =>
    async (operator, request) => {
      const identity = accountOf(id)

      if (identity === undefined) {
        return refusalAnswer('account-gone')
      }

      const body = resetBody.safeParse(await readBody(request))

      if (!body.success) {
        return refusalAnswer('bad-request')
      }

      if (isOwnAccount(operator, identity)) {
        return refusalAnswer('own-account')
      }

      return options.turns.run(identity, async () => {
        // The notice of the reset commits with it, or not at all.
        const notice = await options.mails.twoFactorRemovedJob(identity)
        const mark = options.connections.mark()
        const reset = await options.twoFactors.reset(identity, body.data.factor, notice)

        if (reset.isErr()) {
          return failed(reset.error)
        }

        if (reset.value.kind === 'gone') {
          return refusalAnswer('account-gone')
        }

        if (reset.value.kind === 'changed') {
          return refusalAnswer('two-factor-changed')
        }

        await options.connections.closeEnded(identity, mark, reset.value.ended, CLOSE.revoked)

        return actionDone()
      })
    }
}
