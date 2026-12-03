import { useT } from '@workspace/i18n'
import { Button } from '@workspace/ui/components/ui/button'

import type { AccountEvent } from '../../../application/account-machine/machine'

import { TOUCH_TARGET } from './touch-target'

export interface TwoFactorResetProps {
  /** The id of the second factor the card shows: the press carries it, so the reset is of it. */
  readonly factor: string
  /** Whether the card's flow takes the event now: the button is enabled exactly while it does. */
  readonly can: (event: AccountEvent) => boolean
  /** Runs the button's event; resolves once its action ended, whether it was done. */
  readonly onAct: (event: AccountEvent) => Promise<boolean>
}

/**
 * The reset of the account's second factor, shown while it has one: its press carries the id of
 * the factor the card shows then, which the flow keeps while the confirmation asks.
 */
export function TwoFactorResetView(props: TwoFactorResetProps) {
  const t = useT()
  const reset = { type: 'console.account.two-factor.remove-button', factor: props.factor } as const

  return (
    <Button
      type="button"
      variant="outline"
      className={TOUCH_TARGET}
      disabled={!props.can(reset)}
      onClick={() => void props.onAct(reset)}
      data-testid="console.account.two-factor.remove-button"
    >
      {t('console.account.two-factor.remove')}
    </Button>
  )
}
