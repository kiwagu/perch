import { expect } from 'vitest'

/** The contract's values a text takes, by the name of the parameter each fills. */
export type TextValues = Readonly<Record<string, number>>

/**
 * A catalog text as a view renders it with the contract's values, each filling the parameter of its
 * name. A text that names no parameter for a value fails the test: written with the number by hand,
 * it would go on saying that number once the contract's value changes.
 */
export function textWithValues(text: string, values: TextValues): string {
  return Object.entries(values).reduce((filled, [name, value]) => {
    expect(text, `the text "${text}" takes {${name}} from the contract`).toContain(`{${name}}`)

    return filled.split(`{${name}}`).join(String(value))
  }, text)
}
