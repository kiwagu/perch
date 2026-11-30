// @vitest-environment jsdom
import { fireEvent, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { expectEachCodeMarksItsField } from '../../../../../error-fields.test-support'
import { expectFieldFacts, renderWithFacts } from '../../../../../field-facts.test-support'

import { DeletionFormView, type DeletionFormViewProps } from './deletion-form.view'

function renderView(props: Partial<DeletionFormViewProps> = {}) {
  const handlers = { onChange: vi.fn(), onSend: vi.fn(() => Promise.resolve(true)) }
  const view = (next: Partial<DeletionFormViewProps>) => (
    <DeletionFormView password="" passwordClears={0} can={() => true} {...handlers} {...next} />
  )
  const { rerender } = renderWithFacts(view(props))

  return {
    ...handlers,
    /** Renders the view again with `next` over the props it was given, as the page does. */
    again: (next: Partial<DeletionFormViewProps>) => rerender(view({ ...props, ...next })),
  }
}

const input = (testId: string) => screen.getByTestId(testId) as HTMLInputElement

describe('DeletionFormView, the password shown', () => {
  const PASSWORD = 'user.settings.deletion.password-input'
  const EYE = `${PASSWORD}.visibility-button`

  it('stays shown and focused through new values, and hides it again each time the flow empties it', () => {
    const view = renderView({ password: 'Secret-ann1' })
    const field = input(PASSWORD)

    fireEvent.click(screen.getByTestId(EYE))
    field.focus()

    // New values that are not the flow's clear: the same field, still shown, even once erased.
    view.again({ password: 'Secret-ann12' })
    view.again({ password: '' })
    expect(input(PASSWORD)).toBe(field)
    expect(field.type).toBe('text')
    expect(document.activeElement).toBe(field)

    // The flow empties it, already empty or not: the same field hides it again, keeping the focus.
    view.again({ password: '', passwordClears: 1 })
    expect(input(PASSWORD)).toBe(field)
    expect(field.value).toBe('')
    expect(field.type).toBe('password')
    expect(screen.getByTestId(EYE).getAttribute('data-value')).toBe('show')
    expect(document.activeElement).toBe(field)
  })

  it('keeps the focus on the eye when the flow empties the password while the eye has it', () => {
    const view = renderView({ password: 'Secret-ann1' })
    const pressed = screen.getByTestId(EYE)

    fireEvent.click(pressed)
    pressed.focus()

    view.again({ password: '', passwordClears: 1 })
    expect(screen.getByTestId(EYE)).toBe(pressed)
    expect(pressed.getAttribute('data-value')).toBe('show')
    expect(document.activeElement).toBe(pressed)
  })
})

describe('DeletionFormView', () => {
  it('warns that the link deletes the account for good, with a secret password and its eye', () => {
    renderView()

    expect(screen.getByTestId('user.settings.deletion.form')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Delete the account' })).toBeTruthy()
    expect(screen.getByText(/cannot be undone/)).toBeTruthy()
    expect(input('user.settings.deletion.password-input').type).toBe('password')
    expect(
      screen.getByTestId('user.settings.deletion.password-input.visibility-button'),
    ).toBeTruthy()
    expect(screen.getByTestId('user.settings.deletion.send-button').textContent).toBe(
      'Send the deletion link',
    )
  })

  it('gives the password what the contract says of it', () => {
    renderView()

    expect(expectFieldFacts(document.body)).toEqual(['user.settings.deletion.password-input'])
  })

  it('tells each keystroke, and sends', () => {
    const { onChange, onSend } = renderView()

    fireEvent.change(input('user.settings.deletion.password-input'), {
      target: { value: 'Secret-ann1' },
    })
    fireEvent.submit(screen.getByTestId('user.settings.deletion.form'))

    expect(onChange).toHaveBeenCalledWith('Secret-ann1')
    expect(onSend).toHaveBeenCalled()
  })

  it('asks to open the link of the mail, which deletes only on the press of its page', () => {
    renderView({ message: 'check-your-mail' })

    const message = screen.getByTestId('user.settings.deletion.message')

    expect(message.getAttribute('data-code')).toBe('check-your-mail')
    expect(message.textContent).toContain('Nothing changes until')
  })

  it('shows no message and no error before anything was sent', () => {
    renderView()

    expect(screen.queryByTestId('user.settings.deletion.message')).toBeNull()
    expect(screen.queryByTestId('user.settings.deletion.error')).toBeNull()
  })

  it('says a wrong password under the password field', () => {
    renderView({ error: 'data:INVALID_CREDENTIALS' })

    const error = screen.getByTestId('user.settings.deletion.error')
    const field = input('user.settings.deletion.password-input')

    expect(error.getAttribute('data-code')).toBe('invalid-credentials')
    expect(field.getAttribute('aria-invalid')).toBe('true')
    expect(field.closest('[data-slot="field"]')?.contains(error)).toBe(true)
  })

  it("marks the field each code concerns, as the screen's fields say, and no other", () => {
    const failures: Readonly<Record<string, string>> = {
      'invalid-credentials': 'data:INVALID_CREDENTIALS',
    }

    expectEachCodeMarksItsField('user.settings.deletion.error', (code) =>
      renderView({ error: failures[code] }),
    )
  })

  it.each([
    [
      'data:LAST_ADMIN',
      'last-admin',
      'Make another member an administrator, or remove the others.',
    ],
    ['data:RATE_LIMITED', 'rate-limited', 'Too many attempts.'],
    ['data:OFFLINE', 'failed', 'The mail was not sent.'],
  ])('says %s above the form, under no field', (failure, code, text) => {
    renderView({ error: failure })

    const error = screen.getByTestId('user.settings.deletion.error')

    expect(error.getAttribute('data-code')).toBe(code)
    expect(error.textContent).toContain(text)
    expect(input('user.settings.deletion.password-input').getAttribute('aria-invalid')).toBeNull()
    expect(screen.getByTestId('user.settings.deletion.form').contains(error)).toBe(true)
  })

  it('disables the button while the flow takes no send', () => {
    renderView({ can: () => false })

    expect(
      (screen.getByTestId('user.settings.deletion.send-button') as HTMLButtonElement).disabled,
    ).toBe(true)
  })

  it('asks the flow about the send with the password it holds', () => {
    const can = vi.fn(() => true)

    renderView({ password: 'Secret-old1', can })

    expect(can).toHaveBeenCalledWith({
      type: 'user.settings.deletion.send-button',
      password: 'Secret-old1',
    })
  })
})
