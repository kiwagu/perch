import { err, ok, type Result, ResultAsync } from 'neverthrow'

import { renderAccountMail } from '@workspace/email'
import { JOB_CODES, type JobDone, type JobFailure, type JobHandler } from '@workspace/jobs'
import type { Logger } from '@workspace/logger'
import {
  linkLive,
  SEND_EMAIL,
  SEND_EMAIL_TOKENS,
  type SendEmailPayload,
} from '@workspace/notifications'
import type { Clock } from '@workspace/replica'

import type { MailPort } from '../../mail'

import type { LinkStates } from './link-states.port'

export interface SendEmailOptions {
  readonly mail: MailPort
  readonly links: LinkStates
  readonly clock: Clock
  /** Hears a mail not sent because its link died, by its code and template alone. */
  readonly log: Pick<Logger, 'info'>
}

/**
 * The handler of `send.email`, one mail to one address. A link mail first checks its link as it is
 * now (`LinkStates`, `linkLive`): a dead one ends the job without sending, logged as `link-dead`
 * with its template, never its address or link; a link that could not be read is retried. Then the
 * mail is written as it was queued (`renderAccountMail`: a mail that cannot be written gives up at
 * once, by the render's code) and handed to the mail server, unless the attempt's signal was aborted
 * meanwhile; a server that does not take it is retried. Its link and check are cleared when the job
 * finishes.
 */
export function sendEmail(options: SendEmailOptions): JobHandler<SendEmailPayload> {
  const { mail, links, clock, log } = options

  /** Whether the mail's link still works: a mail that carries no check has nothing to check. */
  const checked = async (payload: SendEmailPayload): Promise<Result<boolean, JobFailure>> => {
    if (payload.check === undefined) {
      return ok(true)
    }

    const state = await links.read(payload.check)

    return state.isErr()
      ? err({ code: state.error.code, terminal: false })
      : ok(linkLive(payload.check, payload.mail.to, state.value, clock.now()))
  }

  const run = async (
    payload: SendEmailPayload,
    signal: AbortSignal,
  ): Promise<Result<JobDone<SendEmailPayload>, JobFailure>> => {
    const live = await checked(payload)

    if (live.isErr()) {
      return err(live.error)
    }

    if (!live.value) {
      log.info(
        { code: 'link-dead', template: payload.mail.template },
        'a mail whose link died was not sent',
      )

      return ok({})
    }

    const written = await renderAccountMail(payload.mail, payload.link)

    if (written.isErr()) {
      return err({ code: written.error.code, terminal: true })
    }

    if (signal.aborted) {
      return err({ code: JOB_CODES.aborted, terminal: false })
    }

    const sent = await mail.send(written.value)

    return sent.isErr() ? err({ code: sent.error.code, terminal: false }) : ok({})
  }

  return {
    kind: SEND_EMAIL,
    tokens: SEND_EMAIL_TOKENS,
    run: (payload, { signal }) => new ResultAsync(run(payload, signal)),
  }
}
