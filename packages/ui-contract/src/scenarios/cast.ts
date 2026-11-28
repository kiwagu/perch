/**
 * A scenario's cast: a letter per browser, the last of which may be a group, `D+`: that device and
 * the ones after it, each another browser. The group's devices after its first are never named
 * alone: a step names them together, `devices <X> onward`, from the group's letter or one before
 * it, and the step that does so with an invariant's count says how many devices it signs in, so
 * the group holds the ones it needs past the letters before it. The check, the schema, the
 * coverage's walk and the scaffold read the cast through these.
 */

/** The mark that ends a group's key: `D+`. */
export const GROUP_MARK = '+'

/** The letter of a key of the cast: `D` for `D` and for the group `D+`. */
export const letterOf = (key: string): string =>
  key.endsWith(GROUP_MARK) ? key.slice(0, -GROUP_MARK.length) : key

/** The key of the cast's group (`D+`), or undefined when it has none. */
export const groupOf = (devices: Readonly<Record<string, string>>): string | undefined =>
  Object.keys(devices).find((key) => key.endsWith(GROUP_MARK))

/** The letter a text names devices together from: `C` in `On devices C onward in turn`. */
export const onwardFrom = (text: string): string | undefined =>
  /\b[Dd]evices ([A-Z]) onward\b/.exec(text)?.[1]

/**
 * Each letter a text names a device by, once, in order: `On device E`, `Device E:`, `device E's`,
 * `devices E onward`.
 */
export const lettersNamedIn = (text: string): string[] => [
  ...new Set([...text.matchAll(/\b[Dd]evices? ([A-Z])\b/g)].map(([, letter = '']) => letter)),
]
