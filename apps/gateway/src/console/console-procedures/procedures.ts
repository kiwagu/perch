import type { DataError } from '@workspace/data'

import type { RpcImplementer, RpcProcedures } from '../../rpc'
import { banAccount } from '../application/ban.policy'
import { changeAccountEmail } from '../application/change-email.policy'
import type { ConsolePorts } from '../application/console.port'
import { listAccounts } from '../application/list.policy'
import { readAccount } from '../application/read.policy'
import { removeAccount } from '../application/remove.policy'
import { removeAccountTwoFactor } from '../application/remove-two-factor.policy'
import { renameAccount } from '../application/rename.policy'
import { resendAccountVerification } from '../application/resend-verification.policy'
import { revokeAccountSessions } from '../application/revoke-sessions.policy'
import { sendAccountReset } from '../application/send-reset.policy'
import { unbanAccount } from '../application/unban.policy'

import { answered, askerOf, cardOutput, listedOutput } from './answers'

/**
 * The console's actions as procedures, each over its use case on `ports`, for the operator whose
 * call it is: the list and the card answered in the contract's shapes, every other action with
 * no output; a refusal answered as the procedure's declared error, a failure of the gateway as
 * `internal` once `onFailure` heard it.
 */
export function consoleProcedures(
  os: RpcImplementer,
  ports: ConsolePorts,
  onFailure: (error: DataError) => void,
): RpcProcedures['accounts'] {
  const list = listAccounts(ports)
  const read = readAccount(ports)
  const rename = renameAccount(ports)
  const changeEmail = changeAccountEmail(ports)
  const ban = banAccount(ports)
  const unban = unbanAccount(ports)
  const revokeSessions = revokeAccountSessions(ports)
  const removeTwoFactor = removeAccountTwoFactor(ports)
  const sendReset = sendAccountReset(ports)
  const resendVerification = resendAccountVerification(ports)
  const remove = removeAccount(ports)
  const { accounts } = os

  return {
    list: accounts.list.handler(({ input, context, errors }) =>
      answered(list(askerOf(context), input).map(listedOutput), errors, onFailure),
    ),
    read: accounts.read.handler(({ input, context, errors }) =>
      answered(read(askerOf(context), input).map(cardOutput), errors, onFailure),
    ),
    rename: accounts.rename.handler(({ input, context, errors }) =>
      answered(rename(askerOf(context), input), errors, onFailure),
    ),
    'change-email': accounts['change-email'].handler(({ input, context, errors }) =>
      answered(changeEmail(askerOf(context), input), errors, onFailure),
    ),
    ban: accounts.ban.handler(({ input, context, errors }) =>
      answered(ban(askerOf(context), input), errors, onFailure),
    ),
    unban: accounts.unban.handler(({ input, context, errors }) =>
      answered(unban(askerOf(context), input), errors, onFailure),
    ),
    'revoke-sessions': accounts['revoke-sessions'].handler(({ input, context, errors }) =>
      answered(revokeSessions(askerOf(context), input), errors, onFailure),
    ),
    'remove-two-factor': accounts['remove-two-factor'].handler(({ input, context, errors }) =>
      answered(removeTwoFactor(askerOf(context), input), errors, onFailure),
    ),
    'send-reset': accounts['send-reset'].handler(({ input, context, errors }) =>
      answered(sendReset(askerOf(context), input), errors, onFailure),
    ),
    'resend-verification': accounts['resend-verification'].handler(({ input, context, errors }) =>
      answered(resendVerification(askerOf(context), input), errors, onFailure),
    ),
    remove: accounts.remove.handler(({ input, context, errors }) =>
      answered(remove(askerOf(context), input), errors, onFailure),
    ),
  }
}
