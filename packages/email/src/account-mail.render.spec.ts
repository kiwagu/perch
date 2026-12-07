import { describe, expect, it } from 'vitest'

import { CONTRACT_ROLES } from '@workspace/kernel'

import { renderAccountDeletedNotice } from './account-deleted-notice.render'
import { type AccountMail, accountMail } from './account-mail'
import { renderAccountMail } from './account-mail.render'
import { renderConfirmEmailMail } from './confirm-email-mail.render'
import { renderDeleteAccountMail } from './delete-account-mail.render'
import { renderEmailChangedNotice } from './email-changed-notice.render'
import { renderInvitationMail } from './invitation-mail.render'
import { renderPasswordChangedNotice } from './password-changed-notice.render'
import { renderResetPasswordMail } from './reset-password-mail.render'
import { renderTwoFactorRemovedNotice } from './two-factor-removed-notice.render'
import { renderVerificationMail } from './verification-mail.render'

const LINK = 'https://front.example.test/path?token=t0k3n'
const person = { to: 'ada@example.test', name: 'Ada', locale: 'es' }

/** Each mail as one request, beside the mail its own render writes from the same values. */
const cases = [
  {
    mail: { template: 'verification', ...person },
    direct: () => renderVerificationMail({ ...person, link: LINK }),
  },
  {
    mail: { template: 'reset-password', ...person },
    direct: () => renderResetPasswordMail({ ...person, link: LINK }),
  },
  {
    mail: { template: 'confirm-email', ...person },
    direct: () => renderConfirmEmailMail({ ...person, link: LINK }),
  },
  {
    mail: { template: 'delete-account', ...person },
    direct: () => renderDeleteAccountMail({ ...person, link: LINK }),
  },
  {
    mail: {
      template: 'invitation',
      to: 'new@example.test',
      locale: 'en',
      organisation: 'Acme',
      role: CONTRACT_ROLES.admin,
    },
    direct: () =>
      renderInvitationMail({
        to: 'new@example.test',
        locale: 'en',
        organisation: 'Acme',
        role: CONTRACT_ROLES.admin,
        link: LINK,
      }),
  },
  {
    mail: { template: 'password-changed', ...person },
    direct: () => renderPasswordChangedNotice({ ...person, link: LINK }),
  },
  {
    mail: { template: 'two-factor-removed', ...person },
    direct: () => renderTwoFactorRemovedNotice({ ...person, link: LINK }),
  },
] as const satisfies ReadonlyArray<{ readonly mail: AccountMail; readonly direct: unknown }>

const notices = [
  {
    mail: { template: 'email-changed', ...person },
    direct: () => renderEmailChangedNotice(person),
  },
  {
    mail: { template: 'account-deleted', ...person },
    direct: () => renderAccountDeletedNotice(person),
  },
] as const satisfies ReadonlyArray<{ readonly mail: AccountMail; readonly direct: unknown }>

describe('renderAccountMail', () => {
  it.each(cases)(
    'writes the $mail.template mail its own render writes',
    async ({ mail, direct }) => {
      const written = await renderAccountMail(mail, LINK)

      expect(written._unsafeUnwrap()).toEqual((await direct())._unsafeUnwrap())
    },
  )

  it.each(notices)('writes the $mail.template notice with no link', async ({ mail, direct }) => {
    const written = await renderAccountMail(mail, undefined)

    expect(written._unsafeUnwrap()).toEqual((await direct())._unsafeUnwrap())
  })

  it.each(cases)('writes no $mail.template mail without its link', async ({ mail }) => {
    const written = await renderAccountMail(mail, undefined)

    expect(written._unsafeUnwrapErr().code).toBe('mail:LINK_LOST')
  })

  it.each(notices)('writes no $mail.template notice given a link', async ({ mail }) => {
    const written = await renderAccountMail(mail, LINK)

    expect(written._unsafeUnwrapErr().code).toBe('mail:LINK_FOUND')
  })
})

describe('accountMail', () => {
  it('takes every mail of the cases', () => {
    for (const { mail } of [...cases, ...notices]) {
      expect(accountMail.safeParse(mail).success).toBe(true)
    }
  })

  it('refuses an unknown template, a mail missing what it is written from, and extra values', () => {
    expect(accountMail.safeParse({ template: 'welcome', ...person }).success).toBe(false)
    expect(accountMail.safeParse({ template: 'verification', to: 'a@example.test' }).success).toBe(
      false,
    )
    expect(
      accountMail.safeParse({ template: 'invitation', to: 'a@example.test', locale: 'en' }).success,
    ).toBe(false)
    expect(
      accountMail.safeParse({ template: 'reset-password', ...person, link: LINK }).success,
    ).toBe(false)
  })
})
