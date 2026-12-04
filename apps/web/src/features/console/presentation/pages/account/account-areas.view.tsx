import { useId } from 'react'

import { useT } from '@workspace/i18n'
import { Button } from '@workspace/ui/components/ui/button'
import { Field, FieldError, FieldLabel } from '@workspace/ui/components/ui/field'
import { Form } from '@workspace/ui/components/ui/form'
import { Input } from '@workspace/ui/components/ui/input'

import type { AccountCard } from '../../../../../platform/accounts.port'
import { concernsOf } from '../../../../../platform/concerns'
import type {
  AccountErrorCode,
  AccountErrors,
  AccountEvent,
} from '../../../application/account-machine/machine'

import { AreaError, areaErrorText } from './area-error.view'
import { TOUCH_TARGET } from './touch-target'
import { TwoFactorResetView } from './two-factor-reset.view'

/** The anchors of the errors drawn above their form or under the field their code concerns. */
const NAME_ERROR_TEST_ID = 'console.account.name.error'
const EMAIL_ERROR_TEST_ID = 'console.account.email.error'

export interface AccountAreasProps {
  readonly account: AccountCard
  /** The code each area's error shows: that of its last refused action. */
  readonly errors: AccountErrors
  /** What the name field holds: the account's name as read, or what was typed since. */
  readonly name: string
  /** What the new email's field holds. */
  readonly email: string
  /** What the ban's reason holds. */
  readonly reason: string
  readonly onName: (name: string) => void
  readonly onEmail: (email: string) => void
  readonly onReason: (reason: string) => void
  /** Whether the card's flow takes the event now: a control is enabled exactly while it does. */
  readonly can: (event: AccountEvent) => boolean
  /** Runs a control's event; resolves once its action ended, whether it was done. */
  readonly onAct: (event: AccountEvent) => Promise<boolean>
}

/** The field each code of `console.account.name.error` concerns, as the screen's `fields` say. */
const NAME_ERROR_FIELDS: Partial<Record<AccountErrorCode, 'name'>> = {
  'name-required': 'name',
  'name-too-long': 'name',
}

/** The field each code of `console.account.email.error` concerns, as the screen's `fields` say. */
const EMAIL_ERROR_FIELDS: Partial<Record<AccountErrorCode, 'email'>> = {
  'email-invalid': 'email',
  'email-taken': 'email',
}

/**
 * The name of the account's profile, shown while it has one; a code that concerns the name shows
 * under its field and marks it, any other above the form, or alone once there is no profile.
 */
function NameArea(props: AccountAreasProps) {
  const t = useT()
  const ids = { input: useId(), error: useId() }
  const code = props.errors.name
  // The field shows only while the account has a profile: a code for it shows above otherwise.
  const concerns = props.account.hasProfile ? concernsOf(NAME_ERROR_FIELDS, code) : undefined
  const save = { type: 'console.account.name.save-button', name: props.name } as const

  return (
    <div className="flex flex-col gap-2">
      {code !== undefined && concerns === undefined ? (
        <AreaError testId={NAME_ERROR_TEST_ID} code={code} />
      ) : null}
      {props.account.hasProfile ? (
        <Form
          onSubmit={() => props.onAct(save)}
          className="flex flex-col gap-2"
          data-testid="console.account.name.form"
        >
          <Field data-invalid={concerns === 'name' ? true : undefined}>
            <FieldLabel htmlFor={ids.input}>{t('console.account.name.label')}</FieldLabel>
            <Input
              id={ids.input}
              value={props.name}
              onChange={(event) => props.onName(event.target.value)}
              aria-invalid={concerns === 'name' ? true : undefined}
              aria-describedby={concerns === 'name' ? ids.error : undefined}
              data-testid="console.account.name.name-input"
            />
            {code !== undefined && concerns === 'name' ? (
              <FieldError id={ids.error} data-testid={NAME_ERROR_TEST_ID} data-code={code}>
                {areaErrorText(t, code)}
              </FieldError>
            ) : null}
          </Field>
          <Button
            type="submit"
            className={`${TOUCH_TARGET} self-start`}
            disabled={!props.can(save)}
            data-testid="console.account.name.save-button"
          >
            {t('console.account.name.save')}
          </Button>
        </Form>
      ) : null}
    </div>
  )
}

/**
 * The account's new email, to which the mail that confirms it goes; a code that concerns the
 * email shows under its field and marks it, any other above the form.
 */
function EmailArea(props: AccountAreasProps) {
  const t = useT()
  const ids = { input: useId(), error: useId() }
  const code = props.errors.email
  const concerns = concernsOf(EMAIL_ERROR_FIELDS, code)
  const send = { type: 'console.account.email.send-button', email: props.email } as const

  return (
    <Form
      onSubmit={() => props.onAct(send)}
      className="flex flex-col gap-2"
      data-testid="console.account.email.form"
    >
      {code !== undefined && concerns === undefined ? (
        <AreaError testId={EMAIL_ERROR_TEST_ID} code={code} />
      ) : null}
      <Field data-invalid={concerns === 'email' ? true : undefined}>
        <FieldLabel htmlFor={ids.input}>{t('console.account.email.label')}</FieldLabel>
        <Input
          id={ids.input}
          autoComplete="off"
          value={props.email}
          onChange={(event) => props.onEmail(event.target.value)}
          aria-invalid={concerns === 'email' ? true : undefined}
          aria-describedby={concerns === 'email' ? ids.error : undefined}
          data-testid="console.account.email.email-input"
        />
        {code !== undefined && concerns === 'email' ? (
          <FieldError id={ids.error} data-testid={EMAIL_ERROR_TEST_ID} data-code={code}>
            {areaErrorText(t, code)}
          </FieldError>
        ) : null}
      </Field>
      <Button
        type="submit"
        className={`${TOUCH_TARGET} self-start`}
        disabled={!props.can(send)}
        data-testid="console.account.email.send-button"
      >
        {t('console.account.email.send')}
      </Button>
    </Form>
  )
}

/** Bans the account with an optional reason while it is not banned; lifts its ban while it is. */
function BanArea(props: AccountAreasProps) {
  const t = useT()
  const reasonId = useId()
  const code = props.errors.ban
  const ban = { type: 'console.account.ban.ban-button', reason: props.reason } as const
  const unban = { type: 'console.account.ban.unban-button' } as const
  const { banned } = props.account

  return (
    <Form
      onSubmit={() => props.onAct(banned ? unban : ban)}
      className="flex flex-col gap-2"
      data-testid="console.account.ban.form"
    >
      {code === undefined ? null : <AreaError testId="console.account.ban.error" code={code} />}
      {banned ? (
        <Button
          type="submit"
          variant="outline"
          className={`${TOUCH_TARGET} self-start`}
          disabled={!props.can(unban)}
          data-testid="console.account.ban.unban-button"
        >
          {t('console.account.ban.unban')}
        </Button>
      ) : (
        <>
          <Field>
            <FieldLabel htmlFor={reasonId}>{t('console.account.ban.reason')}</FieldLabel>
            <Input
              id={reasonId}
              value={props.reason}
              onChange={(event) => props.onReason(event.target.value)}
              data-testid="console.account.ban.reason-input"
            />
          </Field>
          <Button
            type="submit"
            variant="destructive"
            className={`${TOUCH_TARGET} self-start`}
            disabled={!props.can(ban)}
            data-testid="console.account.ban.ban-button"
          >
            {t('console.account.ban.ban')}
          </Button>
        </>
      )}
    </Form>
  )
}

/**
 * The areas of the card that act on the account, each with its own error: its name (while it
 * has a profile), its email, its ban, its devices signed out everywhere, its second factor reset
 * (while it has one), a password reset, its verification mail again (while its email is not
 * verified), and its removal.
 */
export function AccountAreasView(props: AccountAreasProps) {
  const t = useT()
  const { errors } = props
  const { twoFactor } = props.account
  const revoke = { type: 'console.account.sessions.revoke-button' } as const
  const reset = { type: 'console.account.reset.send-button' } as const
  const resend = { type: 'console.account.verification.resend-button' } as const
  const remove = { type: 'console.account.removal.remove-button' } as const

  return (
    <div className="flex flex-col gap-6">
      <NameArea {...props} />
      <EmailArea {...props} />
      <BanArea {...props} />
      <div className="flex flex-col gap-2">
        {errors.sessions === undefined ? null : (
          <AreaError testId="console.account.sessions.error" code={errors.sessions} />
        )}
        {errors.twoFactor === undefined ? null : (
          <AreaError testId="console.account.two-factor.error" code={errors.twoFactor} />
        )}
        {errors.reset === undefined ? null : (
          <AreaError testId="console.account.reset.error" code={errors.reset} />
        )}
        {errors.verification === undefined ? null : (
          <AreaError testId="console.account.verification.error" code={errors.verification} />
        )}
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            className={TOUCH_TARGET}
            disabled={!props.can(revoke)}
            onClick={() => void props.onAct(revoke)}
            data-testid="console.account.sessions.revoke-button"
          >
            {t('console.account.sessions.revoke')}
          </Button>
          {twoFactor === undefined ? null : (
            <TwoFactorResetView factor={twoFactor} can={props.can} onAct={props.onAct} />
          )}
          <Button
            type="button"
            variant="outline"
            className={TOUCH_TARGET}
            disabled={!props.can(reset)}
            onClick={() => void props.onAct(reset)}
            data-testid="console.account.reset.send-button"
          >
            {t('console.account.reset.send')}
          </Button>
          {props.account.emailVerified ? null : (
            <Button
              type="button"
              variant="outline"
              className={TOUCH_TARGET}
              disabled={!props.can(resend)}
              onClick={() => void props.onAct(resend)}
              data-testid="console.account.verification.resend-button"
            >
              {t('console.account.verification.resend')}
            </Button>
          )}
        </div>
      </div>
      <div className="flex flex-col gap-2">
        {errors.removal === undefined ? null : (
          <AreaError testId="console.account.removal.error" code={errors.removal} />
        )}
        <Button
          type="button"
          variant="destructive"
          className={`${TOUCH_TARGET} self-start`}
          disabled={!props.can(remove)}
          onClick={() => void props.onAct(remove)}
          data-testid="console.account.removal.remove-button"
        >
          {t('console.account.removal.remove')}
        </Button>
      </div>
    </div>
  )
}
