// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import type { Locale } from '@workspace/i18n'
import { CONTRACT_VALUES } from '@workspace/kernel'
import { UnsavedInputScope } from '@workspace/ui/unsaved-input'

import { textWithValues } from '../../../../../contract-text.test-support'
import { expectEachCodeMarksItsField } from '../../../../../error-fields.test-support'
import { expectFieldFacts, renderWithFacts } from '../../../../../field-facts.test-support'
import { expectNoStateColour } from '../../../../../field-state-colour.test-support'
import en from '../../i18n/user.en.json'
import es from '../../i18n/user.es.json'

import { type SignInListed, SignInView, type SignInViewProps } from './sign-in.view'

/** What the states of each mode render, as the flow lists them, the resend button aside. */
const RENDERS: Readonly<Record<SignInViewProps['mode'], readonly SignInListed[]>> = {
  'sign-in': ['user.sign-in.forgot-link', 'user.sign-in.passkey-button'],
  'sign-up': [
    'user.sign-in.password-rule-list',
    'user.sign-in.password-confirmation-input',
    'user.sign-in.name-input',
  ],
}

/**
 * Renders the view in the mode `props` gives (sign-in by default), with what a state of that mode
 * renders; `resend` renders the resend button too, as the states asking to check the mail do,
 * `dialog` the dialog past the limit of devices and `codeDialog` the dialog of the code, as the
 * states asking about them do.
 */
function renderView(
  {
    resend = false,
    dialog = false,
    codeDialog = false,
    ...props
  }: Partial<SignInViewProps> & {
    readonly resend?: boolean
    readonly dialog?: boolean
    readonly codeDialog?: boolean
  } = {},
  locale: 'en' | 'es' = 'en',
) {
  const rendered = new Set<SignInListed>([
    ...RENDERS[props.mode ?? 'sign-in'],
    ...(resend ? (['user.sign-in.resend-button'] as const) : []),
    ...(dialog ? (['user.sign-in.device-limit-dialog'] as const) : []),
    ...(codeDialog ? (['user.sign-in.code.dialog'] as const) : []),
  ])
  const handlers = {
    onSubmit: vi.fn(() => Promise.resolve(true)),
    onToggleMode: vi.fn(),
    onTypePassword: vi.fn(),
    onResend: vi.fn((_email: string) => Promise.resolve(true)),
    onForgot: vi.fn((_email: string) => {}),
    onConfirmDeviceLimit: vi.fn(),
    onCancelDeviceLimit: vi.fn(),
    onTypeCode: vi.fn((_code: string) => {}),
    onConfirmCode: vi.fn(),
    onCancelCode: vi.fn(),
    onPasskey: vi.fn(),
  }

  renderWithFacts(
    <SignInView
      startEmail=""
      mode="sign-in"
      code=""
      renders={(anchor) => rendered.has(anchor)}
      can={() => true}
      {...handlers}
      {...props}
    />,
    { locale, es },
  )

  return handlers
}

const type = (testId: string, value: string) =>
  fireEvent.change(screen.getByTestId(testId), { target: { value } })

describe('the question past the limit of devices', () => {
  it('asks in its dialog while the flow renders it, in the language of the app', () => {
    renderView({ dialog: true }, 'es')

    const dialog = screen.getByTestId('user.sign-in.device-limit-dialog')

    expect(dialog.getAttribute('data-code')).toBe('device-limit')
    expect(dialog.textContent).toContain(es['user.sign-in.device-limit.title'])
    expect(dialog.textContent).toContain(es['user.sign-in.device-limit.body'])
  })

  it('confirms, saying nothing of the form: the retry is the attempt that asked', () => {
    const handlers = renderView({ dialog: true, startEmail: 'ann@example.test' })

    type('user.sign-in.password-input', 'Pass-word-1')
    fireEvent.click(screen.getByTestId('user.sign-in.device-limit-dialog.confirm-button'))

    expect(handlers.onConfirmDeviceLimit).toHaveBeenCalledExactlyOnceWith()
  })

  it('goes back to the form on cancel, confirming nothing', () => {
    const handlers = renderView({ dialog: true })

    fireEvent.click(screen.getByTestId('user.sign-in.device-limit-dialog.cancel-button'))

    expect(handlers.onCancelDeviceLimit).toHaveBeenCalled()
    expect(handlers.onConfirmDeviceLimit).not.toHaveBeenCalled()
  })

  it('shows no dialog while the flow does not render it', () => {
    renderView()

    expect(screen.queryByTestId('user.sign-in.device-limit-dialog')).toBeNull()
  })
})

/** The dialog asking the code of the account's second factor. */
const CODE_DIALOG = 'user.sign-in.code.dialog'
const CODE_INPUT = 'user.sign-in.code.code-input'
const CODE_ERROR = 'user.sign-in.code.error'

describe('the code of the second factor', () => {
  it('asks in its dialog, with the input inside, while the flow renders it, in the language of the app', () => {
    renderView({ codeDialog: true }, 'es')

    const dialog = screen.getByTestId(CODE_DIALOG)

    expect(dialog.getAttribute('data-code')).toBe('code-required')
    expect(dialog.contains(screen.getByTestId(CODE_INPUT))).toBe(true)
    expect(dialog.textContent).toContain(es['user.sign-in.code.title'])
    expect(dialog.textContent).toContain(es['user.sign-in.code.body'])
    expect(input(CODE_INPUT).labels?.[0]?.textContent).toBe(es['user.sign-in.code.label'])
    expect(screen.getByTestId(`${CODE_DIALOG}.confirm-button`).textContent).toBe(
      es['user.sign-in.code.confirm'],
    )
    expect(screen.getByTestId(`${CODE_DIALOG}.cancel-button`).textContent).toBe(
      es['user.sign-in.code.cancel'],
    )
  })

  it('asks nothing while the flow does not render the dialog', () => {
    renderView()

    expect(screen.queryByTestId(CODE_DIALOG)).toBeNull()
    expect(screen.queryByTestId(CODE_INPUT)).toBeNull()
  })

  it('focuses the input, shows the code as given and tells each keystroke in it', async () => {
    const { onTypeCode } = renderView({ codeDialog: true, code: '12' })

    expect(input(CODE_INPUT).value).toBe('12')
    expect(input(CODE_INPUT).autocomplete).toBe('one-time-code')
    await waitFor(() => expect(document.activeElement).toBe(input(CODE_INPUT)))

    type(CODE_INPUT, '123')

    expect(onTypeCode).toHaveBeenCalledExactlyOnceWith('123')
  })

  it('gives the input what the contract says of it', () => {
    renderView({ codeDialog: true })

    expect(expectFieldFacts(document.body)).toEqual(expect.arrayContaining([CODE_INPUT]))
  })

  it('confirms and cancels with the buttons, and confirms on Enter in the input', async () => {
    const { onConfirmCode, onCancelCode } = renderView({ codeDialog: true, code: '123456' })

    fireEvent.click(screen.getByTestId(`${CODE_DIALOG}.confirm-button`))
    expect(onConfirmCode).toHaveBeenCalledTimes(1)

    await waitFor(() => expect(document.activeElement).toBe(input(CODE_INPUT)))
    await userEvent.keyboard('{Enter}')
    expect(onConfirmCode).toHaveBeenCalledTimes(2)

    fireEvent.click(screen.getByTestId(`${CODE_DIALOG}.cancel-button`))
    expect(onCancelCode).toHaveBeenCalledTimes(1)
  })

  it('cancels on Escape', async () => {
    const { onConfirmCode, onCancelCode } = renderView({ codeDialog: true })

    await waitFor(() => expect(document.activeElement).toBe(input(CODE_INPUT)))
    await userEvent.keyboard('{Escape}')

    expect(onCancelCode).toHaveBeenCalledTimes(1)
    expect(onConfirmCode).not.toHaveBeenCalled()
  })

  it('holds the confirmation, and Enter, while the flow does not take it, asking about the code as given', async () => {
    const can = vi.fn(
      (event: Parameters<SignInViewProps['can']>[0]) =>
        event.type !== 'user.sign-in.code.dialog.confirm-button',
    )
    const { onConfirmCode } = renderView({ codeDialog: true, code: '123456', can })

    expect(
      (screen.getByTestId(`${CODE_DIALOG}.confirm-button`) as HTMLButtonElement).disabled,
    ).toBe(true)
    expect(can).toHaveBeenCalledWith({
      type: 'user.sign-in.code.dialog.confirm-button',
      code: '123456',
    })

    await waitFor(() => expect(document.activeElement).toBe(input(CODE_INPUT)))
    await userEvent.keyboard('{Enter}')

    expect(onConfirmCode).not.toHaveBeenCalled()
  })

  it("marks the field each code of its error concerns, as the screen's fields say, and no other", () => {
    const failures: Readonly<Record<string, string>> = { 'invalid-code': 'sign-in:CODE_INVALID' }

    expectEachCodeMarksItsField(CODE_ERROR, (code) =>
      renderView({ codeDialog: true, codeError: failures[code] }),
    )
  })

  it('says a wrong code under the input in its dialog, in the language of the app', () => {
    renderView({ codeDialog: true, codeError: 'data:INVALID_CODE' }, 'es')

    const error = screen.getByTestId(CODE_ERROR)

    expect(error.getAttribute('data-code')).toBe('invalid-code')
    expect(error.textContent).toBe(es['user.sign-in.code.error.invalid-code'])
    expect(screen.getByTestId(CODE_DIALOG).contains(error)).toBe(true)
    expect(input(CODE_INPUT).getAttribute('aria-invalid')).toBe('true')
    expect(input(CODE_INPUT).getAttribute('aria-describedby')).toBe(error.getAttribute('id'))
    // Under the input: in its field, after it.
    expect(input(CODE_INPUT).closest('[data-slot="field"]')?.contains(error)).toBe(true)
    expect(
      input(CODE_INPUT).compareDocumentPosition(error) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
  })

  it.each(['data:INVALID_CODE', 'sign-in:CODE_INVALID'])(
    'says %s, a wrong code or no code at all, under the input as an invalid code',
    (failure) => {
      renderView({ codeDialog: true, codeError: failure })

      expect(screen.getByTestId(CODE_ERROR).getAttribute('data-code')).toBe('invalid-code')
      expect(input(CODE_INPUT).getAttribute('aria-invalid')).toBe('true')
    },
  )

  it('says any other failure in the dialog, marking no field', () => {
    renderView({ codeDialog: true, codeError: 'data:AUTH_FAILED' })

    const error = screen.getByTestId(CODE_ERROR)

    expect(error.getAttribute('data-code')).toBe('failed')
    expect(error.textContent).toBe(en['user.sign-in.code.error.failed'])
    expect(input(CODE_INPUT).getAttribute('aria-invalid')).toBeNull()
  })

  it('shows no error of the code until one comes', () => {
    renderView({ codeDialog: true })

    expect(screen.queryByTestId(CODE_ERROR)).toBeNull()
    expect(input(CODE_INPUT).getAttribute('aria-invalid')).toBeNull()
  })
})

describe('the passkey button', () => {
  const PASSKEY = 'user.sign-in.passkey-button'

  it('offers to sign in with a passkey where the flow renders it, and asks for one on a click', () => {
    const { onPasskey } = renderView()

    expect(screen.getByTestId(PASSKEY).textContent).toBe(en['user.sign-in.passkey'])
    expect((screen.getByTestId(PASSKEY) as HTMLButtonElement).type).toBe('button')

    fireEvent.click(screen.getByTestId(PASSKEY))

    expect(onPasskey).toHaveBeenCalledOnce()
  })

  it('offers it in Spanish', () => {
    renderView({}, 'es')

    expect(screen.getByTestId(PASSKEY).textContent).toBe(es['user.sign-in.passkey'])
  })

  it('is not there in the mode sign-up', () => {
    renderView({ mode: 'sign-up' })

    expect(screen.queryByTestId(PASSKEY)).toBeNull()
  })

  it('holds the button while the flow does not take it, and no other button', () => {
    renderView({ can: (event) => event.type !== 'user.sign-in.passkey-button' })

    expect((screen.getByTestId(PASSKEY) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByTestId('user.sign-in.submit-button') as HTMLButtonElement).disabled).toBe(
      false,
    )
  })

  it('asks the flow about it with no values', () => {
    const can = vi.fn(() => true)

    renderView({ can })

    expect(can).toHaveBeenCalledWith({ type: PASSKEY })
  })

  it.each([
    ['data:CODE_EXPIRED', 'code-expired'],
    ['data:PASSKEY_CANCELLED', 'passkey-cancelled'],
    ['data:PASSKEY_UNKNOWN', 'passkey-unknown'],
  ] as const)('says %s above the fields, in both languages', (failure, code) => {
    renderView({ error: failure })

    expect(screen.getByTestId('user.sign-in.error').getAttribute('data-code')).toBe(code)
    expect(screen.getByTestId('user.sign-in.error').textContent).toBe(
      en[`user.sign-in.error.${code}`],
    )

    cleanup()
    renderView({ error: failure }, 'es')

    expect(screen.getByTestId('user.sign-in.error').textContent).toBe(
      es[`user.sign-in.error.${code}`],
    )
  })
})

/** The code the form's error keeps while the password typed again differs. */
const PASSWORDS_DIFFER = 'sign-in:PASSWORDS_DIFFER'

const input = (testId: string) => screen.getByTestId(testId) as HTMLInputElement

const LENGTH = 'user.sign-in.password-rule-list.length-item'
const CHARACTERS = 'user.sign-in.password-rule-list.characters-item'
const DIGIT = 'user.sign-in.password-rule-list.digit-item'
const UPPERCASE = 'user.sign-in.password-rule-list.uppercase-item'
const LOWERCASE = 'user.sign-in.password-rule-list.lowercase-item'
const SYMBOL = 'user.sign-in.password-rule-list.symbol-item'

/** The items of the list of rules, in the order it shows them. */
const RULE_ITEMS = [LENGTH, CHARACTERS, DIGIT, UPPERCASE, LOWERCASE, SYMBOL]

/** The items of the list of rules marked `met`, in order; every other item carries no state. */
function markedMet(): string[] {
  const items = RULE_ITEMS.map((testId) => screen.getByTestId(testId))

  expect(items.map((item) => item.getAttribute('data-state'))).toEqual(
    items.map((item) => (item.getAttribute('data-state') === 'met' ? 'met' : null)),
  )

  return RULE_ITEMS.filter((testId) => screen.getByTestId(testId).getAttribute('data-state'))
}

/** The text tones a rule item can take: muted, the success tone, or red. */
const TONES = ['text-muted-foreground', 'text-success', 'text-destructive']

/**
 * The tones that apply to a rule item in the state it carries, the one that shows last: its plain
 * classes, then its variants of that state. Tailwind's `data-[state=…]:` rule also selects the
 * attribute and comes after the plain utilities, so it wins while it applies.
 */
function tonesOf(testId: string): string[] {
  const item = screen.getByTestId(testId)
  const state = item.getAttribute('data-state')
  const classes = [...item.classList]
  const variant = state ? `data-[state=${state}]:` : undefined
  const applied = [
    ...classes.filter((name) => !name.startsWith('data-[')),
    ...classes.flatMap((name) =>
      variant && name.startsWith(variant) ? [name.slice(variant.length)] : [],
    ),
  ]

  return applied.filter((name) => TONES.includes(name))
}

/** The notice of the last session, once it carries `code`. */
function noticeWith(code: string): HTMLElement {
  const notice = screen.getByTestId('user.sign-in.notice-message')

  expect(notice.getAttribute('data-code')).toBe(code)

  return notice
}

describe('SignInView', () => {
  it('asks for email and password to sign in, and offers to create an account', () => {
    const { onSubmit, onToggleMode } = renderView()

    expect(screen.getByTestId('user.sign-in.form').tagName).toBe('FORM')
    expect(screen.queryByTestId('user.sign-in.password-confirmation-input')).toBeNull()
    expect(screen.queryByTestId('user.sign-in.name-input')).toBeNull()
    expect(input('user.sign-in.password-input').autocomplete).toBe('current-password')
    expect(screen.getByTestId('user.sign-in.toggle-button').getAttribute('data-value')).toBe(
      'sign-up',
    )
    expect(screen.getByTestId('user.sign-in.toggle-button').textContent).toBe(
      en['user.sign-in.create-account'],
    )

    type('user.sign-in.email-input', 'ann@example.test')
    type('user.sign-in.password-input', 'secret-ann')
    fireEvent.click(screen.getByTestId('user.sign-in.submit-button'))

    expect(screen.getByTestId('user.sign-in.submit-button').textContent).toBe(
      en['user.sign-in.sign-in'],
    )
    expect(onSubmit).toHaveBeenCalledWith({
      email: 'ann@example.test',
      password: 'secret-ann',
      confirmation: '',
      name: '',
    })

    fireEvent.click(screen.getByTestId('user.sign-in.toggle-button'))

    // The switch carries the passwords as typed, for the flow to judge on the way into sign-up.
    expect(onToggleMode).toHaveBeenCalledExactlyOnceWith({
      password: 'secret-ann',
      confirmation: '',
    })
  })

  it('starts with the email a page carried over, and signs in with the email as typed', () => {
    const { onSubmit } = renderView({ startEmail: 'ann@example.test' })

    expect(input('user.sign-in.email-input').value).toBe('ann@example.test')

    type('user.sign-in.password-input', 'secret-ann')
    fireEvent.click(screen.getByTestId('user.sign-in.submit-button'))

    expect(onSubmit).toHaveBeenCalledWith({
      email: 'ann@example.test',
      password: 'secret-ann',
      confirmation: '',
      name: '',
    })
  })

  it('also asks for the password again and a name to create an account', () => {
    const { onSubmit } = renderView({ mode: 'sign-up' })

    type('user.sign-in.email-input', 'ann@example.test')
    type('user.sign-in.password-input', 'Secret-ann1')
    type('user.sign-in.password-confirmation-input', 'Secret-ann1')
    type('user.sign-in.name-input', 'Ann')
    fireEvent.click(screen.getByTestId('user.sign-in.submit-button'))

    expect(screen.getByTestId('user.sign-in.submit-button').textContent).toBe(
      en['user.sign-in.sign-up'],
    )
    expect(screen.getByTestId('user.sign-in.toggle-button').getAttribute('data-value')).toBe(
      'sign-in',
    )
    expect(screen.getByTestId('user.sign-in.toggle-button').textContent).toBe(
      en['user.sign-in.have-account'],
    )
    expect(onSubmit).toHaveBeenCalledWith({
      email: 'ann@example.test',
      password: 'Secret-ann1',
      confirmation: 'Secret-ann1',
      name: 'Ann',
    })
  })

  it('gives the email and the password what the contract says of them', () => {
    renderView()

    expect(expectFieldFacts(document.body)).toEqual(
      expect.arrayContaining(['user.sign-in.email-input', 'user.sign-in.password-input']),
    )
  })

  it('gives the name and both passwords what the contract says of them while creating an account', () => {
    renderView({ mode: 'sign-up' })

    expect(expectFieldFacts(document.body)).toEqual(
      expect.arrayContaining([
        'user.sign-in.name-input',
        'user.sign-in.password-input',
        'user.sign-in.password-confirmation-input',
      ]),
    )
  })

  it('asks for the password again to create an account, both as a new password', () => {
    renderView({ mode: 'sign-up' })

    const confirmation = input('user.sign-in.password-confirmation-input')

    expect(confirmation.type).toBe('password')
    expect(confirmation.autocomplete).toBe('new-password')
    expect(confirmation.labels?.[0]?.textContent).toBe(en['user.sign-in.password-confirmation'])
    expect(input('user.sign-in.password-input').autocomplete).toBe('new-password')
  })

  it('tells each keystroke in either password while creating an account, with both as typed', () => {
    const { onTypePassword } = renderView({ mode: 'sign-up' })

    type('user.sign-in.password-input', 'secret-ann')
    type('user.sign-in.password-confirmation-input', 's')
    type('user.sign-in.password-confirmation-input', 'se')
    type('user.sign-in.password-input', 'secret-anx')

    expect(onTypePassword.mock.calls).toEqual([
      ['password', { password: 'secret-ann', confirmation: '' }],
      ['confirmation', { password: 'secret-ann', confirmation: 's' }],
      ['confirmation', { password: 'secret-ann', confirmation: 'se' }],
      ['password', { password: 'secret-anx', confirmation: 'se' }],
    ])
  })

  it('lists the rules of a new password under the password while creating an account only', () => {
    renderView()

    expect(screen.queryByTestId('user.sign-in.password-rule-list')).toBeNull()
    expect(input('user.sign-in.password-input').getAttribute('aria-describedby')).toBeNull()
  })

  it('lists the rules under the password, describing it, none of them met with nothing typed', () => {
    renderView({ mode: 'sign-up' })

    const list = screen.getByTestId('user.sign-in.password-rule-list')
    const password = input('user.sign-in.password-input')

    expect(list.tagName).toBe('UL')
    expect(
      [...list.children].map((item) => [item.getAttribute('data-testid'), item.tagName]),
    ).toEqual(RULE_ITEMS.map((testId) => [testId, 'LI']))
    expect(markedMet()).toEqual([])
    // Under the password: in its own field, after the input, and naming it as its description.
    expect(password.closest('[data-slot="field"]')?.contains(list)).toBe(true)
    expect(password.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(document.getElementById(password.getAttribute('aria-describedby') ?? '')).toBe(list)
  })

  it('marks the rules the password keeps as it is typed', () => {
    renderView({ mode: 'sign-up' })

    type('user.sign-in.password-input', 'abcdefghij')
    expect(markedMet()).toEqual([LENGTH, CHARACTERS, LOWERCASE])

    type('user.sign-in.password-input', 'Abcdefghij1!')
    expect(markedMet()).toEqual(RULE_ITEMS)

    type('user.sign-in.password-input', 'Abcdefg hij1!')
    expect(markedMet()).toEqual([LENGTH, DIGIT, UPPERCASE, LOWERCASE, SYMBOL])

    type('user.sign-in.password-input', 'Abcdefghij1!Abcdefghij1!Abcdefghij1!')
    expect(markedMet()).toEqual([CHARACTERS, DIGIT, UPPERCASE, LOWERCASE, SYMBOL])
  })

  it('shows a kept rule in the success tone and one not kept yet muted, never red', () => {
    renderView({ mode: 'sign-up' })
    type('user.sign-in.password-input', 'abcdefghij')

    expect(tonesOf(LENGTH)).toEqual(['text-muted-foreground', 'text-success'])
    expect(tonesOf(SYMBOL)).toEqual(['text-muted-foreground'])

    type('user.sign-in.password-input', 'abcdefghij!')

    expect(tonesOf(SYMBOL)).toEqual(['text-muted-foreground', 'text-success'])
  })

  /** The length rule's text with the new password's bounds the contract states. */
  const lengthRule = (locale: Locale): string =>
    textWithValues(
      { en, es },
      'user.password-rule.length',
      {
        minLength: CONTRACT_VALUES['new-password'].minLength,
        maxLength: CONTRACT_VALUES['new-password'].maxLength,
      },
      locale,
    )

  it('reads each rule with whether it is met, the icons left out', () => {
    renderView({ mode: 'sign-up' })
    type('user.sign-in.password-input', 'abcdefghij')

    expect(screen.getByTestId(LENGTH).textContent).toBe(
      `${lengthRule('en')}${en['user.password-rule.met']}`,
    )
    expect(screen.getByTestId(SYMBOL).textContent).toBe(
      `${en['user.password-rule.symbol']}${en['user.password-rule.not-met']}`,
    )
    expect(
      screen
        .getByTestId('user.sign-in.password-rule-list')
        .querySelectorAll('svg:not([aria-hidden="true"])'),
    ).toHaveLength(0)
  })

  it('lists the rules in Spanish', () => {
    renderView({ mode: 'sign-up' }, 'es')

    expect(RULE_ITEMS.map((testId) => screen.getByTestId(testId).textContent)).toEqual(
      [
        lengthRule('es'),
        es['user.password-rule.characters'],
        es['user.password-rule.digit'],
        es['user.password-rule.uppercase'],
        es['user.password-rule.lowercase'],
        es['user.password-rule.symbol'],
      ].map((text) => `${text}${es['user.password-rule.not-met']}`),
    )
  })

  it('tells no keystroke in the password while signing in', () => {
    const { onTypePassword } = renderView()

    type('user.sign-in.password-input', 'secret-ann')

    expect(onTypePassword).not.toHaveBeenCalled()
  })

  it('says the passwords differ under the password typed again, marking it invalid, and holds the submit', () => {
    renderView({
      mode: 'sign-up',
      error: PASSWORDS_DIFFER,
      can: (event) => event.type !== 'user.sign-in.submit-button',
    })

    const error = screen.getByTestId('user.sign-in.error')
    const confirmation = input('user.sign-in.password-confirmation-input')

    expect(error.getAttribute('data-code')).toBe('passwords-differ')
    expect(error.textContent).toBe(en['user.sign-in.error.passwords-differ'])
    expect(confirmation.getAttribute('aria-invalid')).toBe('true')
    expect(input('user.sign-in.password-input').getAttribute('aria-invalid')).toBeNull()
    // Under it: in the confirmation's own field, after the input.
    expect(confirmation.closest('[data-slot="field"]')?.contains(error)).toBe(true)
    expect(
      confirmation.compareDocumentPosition(error) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    expect(input('user.sign-in.submit-button').disabled).toBe(true)
  })

  it("marks the field each code concerns, as the screen's fields say, and no other", () => {
    const failures: Readonly<Record<string, string>> = {
      'name-required': 'profile:NAME_REQUIRED',
      'name-too-long': 'profile:NAME_TOO_LONG',
      'sign-up-rejected': 'data:SIGN_UP_REJECTED',
      'passwords-differ': PASSWORDS_DIFFER,
    }

    expectEachCodeMarksItsField('user.sign-in.error', (code) =>
      renderView({ mode: 'sign-up', error: failures[code] }),
    )
  })

  it.each([
    ['profile:NAME_REQUIRED', 'name-required', 'user.sign-in.error.name-required', {}],
    [
      'profile:NAME_TOO_LONG',
      'name-too-long',
      'user.sign-in.error.name-too-long',
      { maxLength: CONTRACT_VALUES['profile.name'].maxLength },
    ],
  ] as const)('says %s under the name, describing it', (failure, code, key, values) => {
    const text = textWithValues({ en, es }, key, values)

    renderView({ mode: 'sign-up', error: failure })

    const error = screen.getByTestId('user.sign-in.error')
    const name = input('user.sign-in.name-input')

    expect(error.getAttribute('data-code')).toBe(code)
    expect(error.textContent).toBe(text)
    expect(name.closest('[data-slot="field"]')?.contains(error)).toBe(true)
    expect(name.compareDocumentPosition(error) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(document.getElementById(name.getAttribute('aria-describedby') ?? '')).toBe(error)
  })

  it('describes the password typed again by its error exactly while the passwords differ', () => {
    const props: SignInViewProps = {
      startEmail: '',
      mode: 'sign-up',
      renders: (anchor) => RENDERS['sign-up'].includes(anchor),
      can: () => true,
      onSubmit: () => Promise.resolve(true),
      onToggleMode: () => {},
      onTypePassword: () => {},
      onForgot: () => {},
      onResend: () => Promise.resolve(true),
      onConfirmDeviceLimit: () => {},
      onCancelDeviceLimit: () => {},
      code: '',
      onTypeCode: () => {},
      onConfirmCode: () => {},
      onCancelCode: () => {},
      onPasskey: () => {},
    }
    const describedBy = () =>
      input('user.sign-in.password-confirmation-input').getAttribute('aria-describedby')
    const { rerender } = renderWithFacts(<SignInView {...props} error={PASSWORDS_DIFFER} />)

    expect(describedBy()).not.toBeNull()
    expect(document.getElementById(describedBy() ?? '')).toBe(
      screen.getByTestId('user.sign-in.error'),
    )

    rerender(<SignInView {...props} error={undefined} />)

    expect(describedBy()).toBeNull()

    rerender(<SignInView {...props} error="data:SIGN_UP_REJECTED" />)

    expect(describedBy()).toBeNull()
  })

  it('says it in Spanish', () => {
    renderView({ mode: 'sign-up', error: PASSWORDS_DIFFER }, 'es')

    expect(screen.getByTestId('user.sign-in.error').textContent).toBe(
      es['user.sign-in.error.passwords-differ'],
    )
    expect(input('user.sign-in.password-confirmation-input').labels?.[0]?.textContent).toBe(
      es['user.sign-in.password-confirmation'],
    )
  })

  it('shows any other reason above the fields, marking none of them invalid', () => {
    renderView({ mode: 'sign-up', error: 'data:SIGN_UP_REJECTED' })

    const error = screen.getByTestId('user.sign-in.error')
    const confirmation = input('user.sign-in.password-confirmation-input')

    expect(error.getAttribute('data-code')).toBe('sign-up-rejected')
    expect(confirmation.getAttribute('aria-invalid')).toBeNull()
    expect(confirmation.closest('[data-slot="field"]')?.contains(error)).toBe(false)
    expect(
      error.compareDocumentPosition(input('user.sign-in.email-input')) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
  })

  it('explains why the last attempt failed', () => {
    renderView({ error: 'data:INVALID_CREDENTIALS' })

    expect(screen.getByTestId('user.sign-in.error').getAttribute('data-code')).toBe(
      'invalid-credentials',
    )
    expect(screen.getByTestId('user.sign-in.error').textContent).toBe(
      en['user.sign-in.error.invalid-credentials'],
    )
  })

  it('asks to wait when the gateway limits the attempts', () => {
    renderView({ error: 'data:RATE_LIMITED' })

    expect(screen.getByTestId('user.sign-in.error').getAttribute('data-code')).toBe('rate-limited')
    expect(screen.getByTestId('user.sign-in.error').textContent).toBe(
      en['user.sign-in.error.rate-limited'],
    )
  })

  it('asks to sign the other account out first when another one is signed in on this browser', () => {
    renderView({ error: 'data:OTHER_ACCOUNT' })

    expect(screen.getByTestId('user.sign-in.error').getAttribute('data-code')).toBe('other-account')
    expect(screen.getByTestId('user.sign-in.error').textContent).toBe(
      'Another account is signed in on this browser. Sign it out first.',
    )
  })

  it('says the email is not verified yet when a sign-in was refused for it', () => {
    renderView({ error: 'data:EMAIL_NOT_VERIFIED' })

    expect(screen.getByTestId('user.sign-in.error').getAttribute('data-code')).toBe(
      'email-not-verified',
    )
    expect(screen.getByTestId('user.sign-in.error').textContent).toBe(
      en['user.sign-in.error.email-not-verified'],
    )
  })

  it.each([
    ['en', en],
    ['es', es],
  ] as const)(
    'says the account is banned in the error, in %s, offering no resend',
    (locale, texts) => {
      renderView({ error: 'data:ACCOUNT_BANNED' }, locale)

      const error = screen.getByTestId('user.sign-in.error')

      expect(error.getAttribute('data-code')).toBe('account-banned')
      expect(error.textContent).toBe(texts['user.sign-in.error.account-banned'])
      expect(error.textContent).not.toBe(texts['user.sign-in.error.email-not-verified'])
      expect(screen.queryByTestId('user.sign-in.resend-button')).toBeNull()
      expect(screen.queryByTestId('user.sign-in.notice-message')).toBeNull()
    },
  )

  it('asks to open the link of the mail sent to the address it went to, whatever the field holds', () => {
    renderView({ mail: 'check-your-mail', sentTo: 'ann@example.test' })
    type('user.sign-in.email-input', 'bob@example.test')

    const message = screen.getByTestId('user.sign-in.mail-message')

    expect(message.getAttribute('data-code')).toBe('check-your-mail')
    expect(message.textContent).toBe(
      en['user.sign-in.mail.check-your-mail'].replace('{email}', 'ann@example.test'),
    )
  })

  it('asks it in Spanish', () => {
    renderView({ mail: 'check-your-mail', sentTo: 'ann@example.test' }, 'es')

    expect(screen.getByTestId('user.sign-in.mail-message').textContent).toBe(
      es['user.sign-in.mail.check-your-mail'].replace('{email}', 'ann@example.test'),
    )
  })

  it('shows no mail message and no resend unless told', () => {
    renderView()

    expect(screen.queryByTestId('user.sign-in.mail-message')).toBeNull()
    expect(screen.queryByTestId('user.sign-in.resend-button')).toBeNull()
  })

  it('offers to send the mail again to the email typed', () => {
    const { onResend, onSubmit } = renderView({ resend: true })

    type('user.sign-in.email-input', 'ann@example.test')

    const resend = screen.getByTestId('user.sign-in.resend-button') as HTMLButtonElement

    expect(resend.textContent).toBe(en['user.sign-in.resend'])
    expect(resend.disabled).toBe(false)

    fireEvent.click(resend)

    expect(onResend).toHaveBeenCalledWith('ann@example.test')
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('holds the resend while it cannot run', () => {
    const { onResend } = renderView({
      resend: true,
      can: (event) => event.type !== 'user.sign-in.resend-button',
    })
    const resend = screen.getByTestId('user.sign-in.resend-button') as HTMLButtonElement

    expect(resend.disabled).toBe(true)

    fireEvent.click(resend)

    expect(onResend).not.toHaveBeenCalled()
  })

  it('says nothing about how the last session ended unless the session left a notice', () => {
    renderView()

    expect(screen.queryByTestId('user.sign-in.notice-message')).toBeNull()
  })

  it('asks to sign in again to send the changes this device kept when it was signed out', () => {
    renderView({ notice: 'resend-after-sign-in' })

    expect(noticeWith('resend-after-sign-in').textContent).toBe(
      en['user.sign-in.notice.resend-after-sign-in'],
    )
  })

  it('asks the same in Spanish', () => {
    renderView({ notice: 'resend-after-sign-in' }, 'es')

    expect(noticeWith('resend-after-sign-in').textContent).toBe(
      es['user.sign-in.notice.resend-after-sign-in'],
    )
  })

  it('says an operator banned the account, naming no reason', () => {
    renderView({ notice: 'account-banned' })

    expect(noticeWith('account-banned').textContent).toBe(
      'Your account was banned, so you were signed out. You can sign in again once the ban is lifted.',
    )
  })

  it('says the account was banned in Spanish', () => {
    renderView({ notice: 'account-banned' }, 'es')

    expect(noticeWith('account-banned').textContent).toBe(es['user.sign-in.notice.account-banned'])
    expect(es['user.sign-in.notice.account-banned']).toBeTruthy()
  })

  it('says the device was signed out from another device', () => {
    renderView({ notice: 'signed-out-elsewhere' })

    expect(noticeWith('signed-out-elsewhere').textContent).toBe(
      'You were signed out from another device.',
    )
  })

  it('shows each password as typed on a click of its eye, and hides it again on the next', () => {
    const onTypePassword = renderView({ mode: 'sign-up' }).onTypePassword

    for (const testId of [
      'user.sign-in.password-input',
      'user.sign-in.password-confirmation-input',
    ]) {
      const eye = screen.getByTestId(`${testId}.visibility-button`)

      type(testId, 'Secret-ann1')
      expect(input(testId).type).toBe('password')
      expect(eye.getAttribute('data-value')).toBe('show')
      expect(eye.getAttribute('aria-label')).toBe(en['user.password.show'])

      fireEvent.click(eye)

      expect(input(testId).type).toBe('text')
      expect(input(testId).value).toBe('Secret-ann1')
      expect(eye.getAttribute('data-value')).toBe('hide')
      expect(eye.getAttribute('aria-label')).toBe(en['user.password.hide'])

      fireEvent.click(eye)

      expect(input(testId).type).toBe('password')
      expect(eye.getAttribute('data-value')).toBe('show')
    }

    // The eye is presentation only: the flow hears the keystrokes, never the clicks.
    expect(onTypePassword).toHaveBeenCalledTimes(2)
  })

  it('offers to ask for a reset mail in the mode sign-in, carrying the email as typed', () => {
    const { onForgot } = renderView()

    type('user.sign-in.email-input', 'ann@example.test')
    fireEvent.click(screen.getByTestId('user.sign-in.forgot-link'))

    expect(onForgot).toHaveBeenCalledWith('ann@example.test')
  })

  it('offers no reset mail in the mode sign-up', () => {
    renderView({ mode: 'sign-up' })

    expect(screen.queryByTestId('user.sign-in.forgot-link')).toBeNull()
  })

  it('says the device was signed out because the password changed', () => {
    renderView({ notice: 'password-changed-elsewhere' })

    expect(noticeWith('password-changed-elsewhere').textContent).toBe(
      'Your password was changed, so you were signed out. Sign in with the new password.',
    )
  })

  it("says a sign-in on another device went past the account's limit and signed this one out", () => {
    renderView({ notice: 'device-limit-elsewhere' })

    expect(noticeWith('device-limit-elsewhere').textContent).toBe(
      'You were signed out: your account was signed in on more devices than it may be at once, and this one was used least recently.',
    )
  })

  it('says a new password was set in another tab, naming no account', () => {
    renderView({ notice: 'password-reset-elsewhere' })

    expect(noticeWith('password-reset-elsewhere').textContent).toBe(
      'A new password was set in another tab. Sign in with it.',
    )
  })

  it('says the data leaves this device once the other tabs are closed when another tab held its delete up', () => {
    renderView({ notice: 'delete-pending' })

    expect(noticeWith('delete-pending').textContent).toBe(
      'You are signed out. Your data leaves this device once the other Perch tabs are closed.',
    )
  })

  it('says it in Spanish', () => {
    renderView({ notice: 'signed-out-elsewhere' }, 'es')

    expect(noticeWith('signed-out-elsewhere').textContent).toBe(
      es['user.sign-in.notice.signed-out-elsewhere'],
    )
  })

  it('holds the submit while the flow does not take it', () => {
    renderView({ can: (event) => event.type !== 'user.sign-in.submit-button' })

    expect((screen.getByTestId('user.sign-in.submit-button') as HTMLButtonElement).disabled).toBe(
      true,
    )
  })

  it('holds the switch of mode while the flow does not take it, and no other button', () => {
    renderView({
      resend: true,
      can: (event) => event.type !== 'user.sign-in.toggle-button',
    })

    expect((screen.getByTestId('user.sign-in.toggle-button') as HTMLButtonElement).disabled).toBe(
      true,
    )
    expect((screen.getByTestId('user.sign-in.submit-button') as HTMLButtonElement).disabled).toBe(
      false,
    )
    expect((screen.getByTestId('user.sign-in.resend-button') as HTMLButtonElement).disabled).toBe(
      false,
    )
  })

  it('asks the flow about each button with the values as typed', () => {
    const can = vi.fn(() => true)

    renderView({ mode: 'sign-up', resend: true, can })
    type('user.sign-in.email-input', 'ann@example.test')
    type('user.sign-in.password-input', 'Secret-new1')
    type('user.sign-in.password-confirmation-input', 'Secret-new1')
    type('user.sign-in.name-input', 'Ann')

    expect(can).toHaveBeenCalledWith({
      type: 'user.sign-in.resend-button',
      email: 'ann@example.test',
    })
    expect(can).toHaveBeenCalledWith({
      type: 'user.sign-in.submit-button',
      form: { email: 'ann@example.test', password: 'Secret-new1', name: 'Ann', locale: 'en' },
      confirmation: 'Secret-new1',
    })
    expect(can).toHaveBeenCalledWith({
      type: 'user.sign-in.toggle-button',
      password: 'Secret-new1',
      confirmation: 'Secret-new1',
    })
  })

  it('speaks Spanish', () => {
    renderView({}, 'es')

    expect(screen.getByTestId('user.sign-in.submit-button').textContent).toBe(
      es['user.sign-in.sign-in'],
    )
  })
})

/** Renders the view in `mode` inside a scope tracking unsaved input, as the app's pages are. */
function renderTracked(mode: SignInViewProps['mode']) {
  renderWithFacts(
    <UnsavedInputScope>
      <SignInView
        startEmail=""
        mode={mode}
        renders={(anchor) => RENDERS[mode].includes(anchor)}
        can={() => true}
        onSubmit={() => Promise.resolve(true)}
        onToggleMode={() => {}}
        onTypePassword={() => {}}
        onResend={() => Promise.resolve(true)}
        onForgot={() => {}}
        onConfirmDeviceLimit={() => {}}
        onCancelDeviceLimit={() => {}}
        code=""
        onTypeCode={() => {}}
        onConfirmCode={() => {}}
        onCancelCode={() => {}}
        onPasskey={() => {}}
      />
    </UnsavedInputScope>,
  )
}

describe('the state colour of the fields', () => {
  it.each([
    ['sign-in', 'user.sign-in.email-input', 'ann@example.test'],
    ['sign-in', 'user.sign-in.password-input', 'Abcdefghi1!'],
    ['sign-up', 'user.sign-in.name-input', 'Ann'],
    ['sign-up', 'user.sign-in.password-confirmation-input', 'Abcdefghi1!'],
  ] as const)('draws none in %s mode on %s', (mode, testId, value) => {
    renderTracked(mode)
    type(testId, value)

    expectNoStateColour(screen.getByTestId(testId))
  })
})
