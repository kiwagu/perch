/**
 * The form a field belongs to. When a submit starts, the form captures what each of its fields
 * holds; when that submit saved, each captured field takes the value it held then as the last
 * value the app gave it, except a field its flow emptied (`clears`) during the save, which keeps
 * the emptied value. What was typed during the save, and a field added since, stay unsaved.
 * The form also says whether its fields mark their state; a field's own say wins, then its facts'.
 */

import { createContext, useContext } from 'react'

import { useFieldFacts } from '@workspace/ui/field-facts'

/** Captures what the field holds now, and returns how to mark that value saved. */
export type Capture = () => () => void

export interface FormScope {
  /** Enlists a field's capture; the return value unlists it. */
  readonly enlist: (capture: Capture) => () => void
  /** Whether the form's fields mark their state, unless a field says otherwise. */
  readonly marksState: boolean
}

export const FormScopeContext = createContext<FormScope | undefined>(undefined)

export const useFormScope = (): FormScope | undefined => useContext(FormScopeContext)

/** Whether a field marks its state: its own say, else its facts' (by its anchor), else its form's, else true. */
export const useMarksState = (own: boolean | undefined, anchor?: string | undefined): boolean => {
  const facts = useFieldFacts(anchor)
  const form = useFormScope()

  return own ?? facts?.marksState ?? form?.marksState ?? true
}
