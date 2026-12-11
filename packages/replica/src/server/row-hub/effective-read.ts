import { type AccessRules, atLeast, levelOf, type Member } from '@workspace/kernel'

/**
 * Whether a member reads a row: its level on the row (the kernel's, over the table's rules) is at
 * least `read`, and the row is not withdrawn. The one predicate of what the hub sends: a
 * subscribe's answer, a command's target and every fan-out ask it.
 */
export function effectiveRead(
  member: Member,
  rules: AccessRules | undefined,
  row: Readonly<Record<string, unknown>>,
  withdrawn: boolean,
): boolean {
  return !withdrawn && atLeast(levelOf(member, rules, row), 'read')
}
