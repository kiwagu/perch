import { type RefCallback, useCallback, useRef } from 'react'

/**
 * The ref of a field that the flow's `clear` replaces by a new one (a new key): the new field
 * takes the focus the one it replaces held at that moment, so a person still in the field stays in
 * it, and a field the person was not in takes none. React lets go of the old field's ref before it
 * takes that field off the page, so whether it held the focus is read while it still can.
 */
export function useFocusCarry(): RefCallback<HTMLInputElement> {
  const held = useRef(false)

  return useCallback((field: HTMLInputElement) => {
    if (held.current) {
      held.current = false
      field.focus()
    }

    return () => {
      held.current = field.ownerDocument.activeElement === field
    }
  }, [])
}
