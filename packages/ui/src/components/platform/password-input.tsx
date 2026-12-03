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

/** The count of the flow's clears as a press of the eye began. */
interface Began {
  readonly clears: number | undefined
}

/**
 * A password input with its eye beside it, which shows what the input holds as typed or hides it
 * again. Whether it shows is the input's own: presentation only, never an event of a flow, so the
 * eye is always enabled, the input disabled or not, and its `data-value` names what a click does
 * (`show` while the input hides its value, `hide` while it shows it). Only the flow's emptying of
 * it, counted in `clears`, hides it on its own, and a press of the eye the emptying outlived does
 * nothing.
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

  // As each kind of press of the eye began: a pointer's, whose click counts it (`detail` 1 and up),
  // and Space's, whose release clicks (`detail` 0). A press the flow's clear outlived does nothing,
  // so a press begun on hide never ends by showing the emptied field.
  const pointerAt = useRef<Began | undefined>(undefined)
  const spaceAt = useRef<Began | undefined>(undefined)
  // Enter's click, which the browser makes with the keydown that began it: no clear comes between
  // them, and it takes no other press's beginning.
  const entering = useRef(false)

  // A new count of the flow's clears hides it again, in the same render.
  if (clears !== hiddenAt) {
    setHiddenAt(clears)
    setShown(false)
  }

  const toggle = () => setShown((now) => !now)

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
        onPointerDown={() => {
          pointerAt.current = { clears }
        }}
        onKeyDown={(event) => {
          // A held key repeats its keydown: its press began at the first one, and a held Enter,
          // whose repeats the browser would click, acts once. A held Space whose first keydown the
          // eye did not keep (focus left it meanwhile) presses nothing: the browser would arm a
          // click on release with its repeat. Other keys press nothing.
          if (event.key === 'Enter' && event.repeat) {
            event.preventDefault()
          } else if (event.key === 'Enter') {
            entering.current = true
          } else if (event.key === ' ' && !event.repeat) {
            spaceAt.current = { clears }
          } else if (event.key === ' ' && spaceAt.current === undefined) {
            event.preventDefault()
          }
        }}
        onKeyUp={(event) => {
          if (event.key === 'Enter') {
            entering.current = false
          }
        }}
        onBlur={() => {
          entering.current = false
          spaceAt.current = undefined
        }}
        onClick={(event) => {
          if (entering.current) {
            entering.current = false
            toggle()

            return
          }

          const press = event.detail > 0 ? pointerAt : spaceAt
          const began = press.current

          press.current = undefined

          if (began === undefined || began.clears === clears) {
            toggle()
          }
        }}
        data-testid={testIdFor(testId, 'visibility-button')}
        data-value={shown ? 'hide' : 'show'}
      >
        {shown ? <EyeOffIcon aria-hidden="true" /> : <EyeIcon aria-hidden="true" />}
      </Button>
    </div>
  )
}
