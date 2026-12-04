import { errAsync, type ResultAsync } from 'neverthrow'

import { renderAccountDeletedNotice } from './account-deleted-notice.render'
import type { AccountMail } from './account-mail'
import { renderConfirmEmailMail } from './confirm-email-mail.render'
import { renderDeleteAccountMail } from './delete-account-mail.render'
import { renderEmailChangedNotice } from './email-changed-notice.render'
import { renderInvitationMail } from './invitation-mail.render'
import { LINK_FOUND, LINK_LOST, type MailWriteError } from './mail.error'
import type { RenderedMail } from './mail.render'
import { renderPasswordChangedNotice } from './password-changed-notice.render'
import { renderResetPasswordMail } from './reset-password-mail.render'
import { renderTwoFactorRemovedNotice } from './two-factor-removed-notice.render'
import { renderVerificationMail } from './verification-mail.render'

/**
 * Writes `mail` with its own template, `link` being its link. A mail that carries a link and is
 * given none answers `mail:LINK_LOST`; a notice that carries none and is given one answers
 * `mail:LINK_FOUND`; each template's own refusals stand. Never with the address, a name or the link.
 */
export function renderAccountMail(
  mail: AccountMail,
  link: string | undefined,
): ResultAsync<RenderedMail, MailWriteError> {
  switch (mail.template) {
    case 'email-changed':
      return link === undefined ? renderEmailChangedNotice(mail) : errAsync(LINK_FOUND)
    case 'account-deleted':
      return link === undefined ? renderAccountDeletedNotice(mail) : errAsync(LINK_FOUND)
  }

  if (link === undefined) {
    return errAsync(LINK_LOST)
  }

  switch (mail.template) {
    case 'verification':
      return renderVerificationMail({ ...mail, link })
    case 'reset-password':
      return renderResetPasswordMail({ ...mail, link })
    case 'confirm-email':
      return renderConfirmEmailMail({ ...mail, link })
    case 'delete-account':
      return renderDeleteAccountMail({ ...mail, link })
    case 'invitation':
      return renderInvitationMail({ ...mail, link })
    case 'password-changed':
      return renderPasswordChangedNotice({ ...mail, link })
    case 'two-factor-removed':
      return renderTwoFactorRemovedNotice({ ...mail, link })
  }
}
