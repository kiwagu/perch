import { cn } from 'cn'
import { EyeIcon, EyeOffIcon } from 'lucide-react'
import { useRef, useState } from 'react'

import { Button } from '@workspace/ui/components/ui/button'
import { Input, type InputProps } from '@workspace/ui/components/ui/input'
import { testIdFor } from '@workspace/ui-contract/anchors'

export interface PasswordInputProps extends Omit<InputProps, 'type'> {
  /** The input's anchor; its eye carries `<testId>.visibility-button`. */
  readonly testId: string
  /** The eye's accessible name while the input hides what it holds: a click shows it. */
  readonly showLabel: string
  /** The eye's accessible name while the input shows what it holds: a click hides it. */
  readonly hideLabel: string
  /**
   * How many times the screen's flow has emptied the input: each new count hides what it holds
   * again, the same input and eye keeping their focus, and the input takes the emptied value as
   * the app's (`Input`'s `clears`); any other change of its value leaves it as it is.
   */
  readonly clears?: number | undefined
}

/**
 * A password input with its eye beside it, which shows what the input holds as typed or hides it
 * again. Whether it shows is the input's own: presentation only, never an event of a flow, so the
 * eye is always enabled, the input disabled or not, and its `data-value` names what a click does
 * (`show` while the input hides its value, `hide` while it shows it). Only the flow's emptying of
 * it, counted in `clears`, hides it on its own.
 */
export function PasswordInput({
  testId,
  showLabel,
  hideLabel,
  clears,
  className,
  ...props
}: PasswordInputProps) {
  const [shown, setShown] = useState(false)
  const [hiddenAt, setHiddenAt] = useState(clears)

  // The count of clears as a press of the eye began: a press the flow's clear outlived does nothing,
  // so a press begun on hide never ends by showing the emptied field.
  const pressedAt = useRef<{ readonly clears: number | undefined } | undefined>(undefined)

  // A new count of the flow's clears hides it again, in the same render.
  if (clears !== hiddenAt) {
    setHiddenAt(clears)
    setShown(false)
  }

  const press = () => {
    pressedAt.current = { clears }
  }
  const toggle = () => {
    const began = pressedAt.current

    pressedAt.current = undefined

    if (began === undefined || began.clears === clears) {
      setShown((now) => !now)
    }
  }

  return (
    <div className="relative w-full">
      <Input
        {...props}
        clears={clears}
        type={shown ? 'text' : 'password'}
        className={cn('pr-11', className)}
        data-testid={testId}
      />
      <Button
        type="button"
        variant="ghost"
        className="absolute inset-y-0 right-0 h-full w-11 rounded-l-none text-muted-foreground"
        aria-label={shown ? hideLabel : showLabel}
        aria-pressed={shown}
        onPointerDown={press}
        // A held key repeats its keydown: the press began at its first one.
        onKeyDown={(event) => {
          if (!event.repeat) {
            press()
          }
        }}
        onClick={toggle}
        data-testid={testIdFor(testId, 'visibility-button')}
        data-value={shown ? 'hide' : 'show'}
      >
        {shown ? <EyeOffIcon aria-hidden="true" /> : <EyeIcon aria-hidden="true" />}
      </Button>
    </div>
  )
}
