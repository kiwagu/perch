/**
 * The controls that ask the frame's confirmation before their destructive action runs, each with
 * the code it asks with: the anchors of the contract that carry `asks`, which the loader derives
 * from the verb of the action they run. `confirmations-contract.spec.ts` holds the table to the
 * contract.
 */

export const CONFIRMATION = 'app-shell.confirmation'

export const ASKING_CONTROLS: Readonly<Record<string, string>> = {
  'console.account.ban.ban-button': 'accounts-ban',
  // The reason's field is bound to the ban too, so the contract derives the question on it; no
  // event is named by it: its form's submit is the ban button's.
  'console.account.ban.reason-input': 'accounts-ban',
  'console.account.removal.remove-button': 'accounts-remove',
  'console.account.sessions.revoke-button': 'accounts-revoke-sessions',
  'console.account.two-factor.remove-button': 'accounts-remove-two-factor',
  'device.list.revoke-button': 'devices-revoke',
  'organisation.members.remove-button': 'organisations-remove',
  'organisation.notes.delete-button': 'note-delete',
  'organisation.sent.revoke-button': 'organisations-revoke-invitation',
  'user.delete-account.delete-button': 'delete-account',
  'user.settings.passkeys.remove-button': 'passkeys-remove',
}

/** The code `control` asks the confirmation with; none when it runs nothing destructive. */
export const questionOf = (control: string): string | undefined =>
  Object.hasOwn(ASKING_CONTROLS, control) ? ASKING_CONTROLS[control] : undefined
