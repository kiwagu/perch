// @vitest-environment jsdom
import { fireEvent, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { expectEachCodeMarksItsField } from '../../../../../error-fields.test-support'
import { expectFieldFacts, renderWithFacts } from '../../../../../field-facts.test-support'
import { SETTINGS_PASSWORDS_DIFFER } from '../../../application/settings/settings-machine'

import {
  type PasswordFormClears,
  type PasswordFormValues,
  PasswordFormView,
  type PasswordFormViewProps,
} from './password-form.view'

const EMPTY: PasswordFormValues = { current: '', password: '', confirmation: '' }
const NO_PASSWORD_CLEARS: PasswordFormClears = { current: 0, password: 0, confirmation: 0 }

const CURRENT = 'user.settings.password.current-password-input'
const NEW = 'user.settings.password.new-password-input'
const CONFIRMATION = 'user.settings.password.password-confirmation-input'

function renderView(props: Partial<PasswordFormViewProps> = {}) {
  const handlers = { onChange: vi.fn(), onSave: vi.fn(() => Promise.resolve(true)) }
  const view = (next: Partial<PasswordFormViewProps>) => (
    <PasswordFormView
      values={EMPTY}
      clears={NO_PASSWORD_CLEARS}
      can={() => true}
      {...handlers}
      {...next}
    />
  )
  const { rerender } = renderWithFacts(view(props))

  return {
    ...handlers,
    /** Renders the view again with `next` over the props it was given, as the page does. */
    again: (next: Partial<PasswordFormViewProps>) => rerender(view({ ...props, ...next })),
  }
}

const input = (testId: string) => screen.getByTestId(testId) as HTMLInputElement
const eye = (testId: string) => screen.getByTestId(`${testId}.visibility-button`)

describe('PasswordFormView, a password shown', () => {
  it('keeps each one shown and focused through new values, and hides one again each time the flow empties it', () => {
    const typed = { current: 'Secret-old1', password: 'Secret-new1', confirmation: 'Secret-new1' }
    const view = renderView({ values: typed })
    const fields = [CURRENT, NEW, CONFIRMATION].map(input)

    for (const testId of [CURRENT, NEW, CONFIRMATION]) {
      fireEvent.click(eye(testId))
    }
    input(NEW).focus()

    // New values that are not the flow's clear: the same fields, still shown, even once erased.
    view.again({ values: { ...typed, password: 'Secret-new12' } })
    view.again({ values: EMPTY })
    expect([CURRENT, NEW, CONFIRMATION].map(input)).toStrictEqual(fields)
    expect(fields.map((field) => field.type)).toEqual(['text', 'text', 'text'])
    expect(document.activeElement).toBe(input(NEW))

    // The flow empties the current password: that same field hides it again, the others as they were.
    view.again({ values: EMPTY, clears: { ...NO_PASSWORD_CLEARS, current: 1 } })
    expect([CURRENT, NEW, CONFIRMATION].map(input)).toStrictEqual(fields)
    expect([input(CURRENT).type, eye(CURRENT).getAttribute('data-value')]).toEqual([
      'password',
      'show',
    ])
    expect([input(NEW).type, input(CONFIRMATION).type]).toEqual(['text', 'text'])
    expect(document.activeElement).toBe(input(NEW))
  })

  it('keeps the focus in a field, or on its eye, that the flow empties while the person is there', () => {
    const view = renderView({ values: { ...EMPTY, confirmation: 'Secret-new1' } })

    fireEvent.click(eye(CONFIRMATION))
    input(CONFIRMATION).focus()

    view.again({ values: EMPTY, clears: { ...NO_PASSWORD_CLEARS, confirmation: 1 } })
    expect(document.activeElement).toBe(input(CONFIRMATION))
    expect(input(CONFIRMATION).type).toBe('password')

    fireEvent.click(eye(CONFIRMATION))
    eye(CONFIRMATION).focus()
    const pressed = eye(CONFIRMATION)

    view.again({ values: EMPTY, clears: { ...NO_PASSWORD_CLEARS, confirmation: 2 } })
    expect(eye(CONFIRMATION)).toBe(pressed)
    expect(pressed.getAttribute('data-value')).toBe('show')
    expect(document.activeElement).toBe(pressed)
  })
})

describe('PasswordFormView', () => {
  it('tells each keystroke with every value as it is after it', () => {
    const { onChange } = renderView({ values: { ...EMPTY, current: 'Secret-old1' } })

    fireEvent.change(input(NEW), { target: { value: 'Secret-new1' } })

    expect(onChange).toHaveBeenCalledWith('password', {
      current: 'Secret-old1',
      password: 'Secret-new1',
      confirmation: '',
    })
  })

  it('shows the values the page gives it, the rules the new one keeps, and the eye of each password', () => {
    renderView({ values: { current: 'Secret-old1', password: 'abcdefghij', confirmation: '' } })

    expect(input(CURRENT).value).toBe('Secret-old1')
    expect(
      screen
        .getByTestId('user.settings.password-rule-list.lowercase-item')
        .getAttribute('data-state'),
    ).toBe('met')

    for (const testId of [CURRENT, NEW, CONFIRMATION]) {
      fireEvent.click(screen.getByTestId(`${testId}.visibility-button`))

      expect(input(testId).type).toBe('text')
    }
  })

  it('gives the current password, the new one and its confirmation what the contract says of them', () => {
    renderView()

    expect(expectFieldFacts(document.body)).toEqual(
      expect.arrayContaining([CURRENT, NEW, CONFIRMATION]),
    )
  })

  it.each([
    ['data:INVALID_CREDENTIALS', 'invalid-credentials', CURRENT],
    ['data:PASSWORD_REJECTED', 'password-rejected', NEW],
    [SETTINGS_PASSWORDS_DIFFER, 'passwords-differ', CONFIRMATION],
  ])('says %s under the field it concerns', (failure, code, field) => {
    renderView({ error: failure })

    const error = screen.getByTestId('user.settings.password.error')

    expect(error.getAttribute('data-code')).toBe(code)
    expect(input(field).getAttribute('aria-invalid')).toBe('true')
    expect(input(field).closest('[data-slot="field"]')?.contains(error)).toBe(true)
  })

  it("marks the field each code concerns, as the screen's fields say, and no other", () => {
    const failures: Readonly<Record<string, string>> = {
      'invalid-credentials': 'data:INVALID_CREDENTIALS',
      'password-rejected': 'data:PASSWORD_REJECTED',
      'passwords-differ': SETTINGS_PASSWORDS_DIFFER,
    }

    expectEachCodeMarksItsField('user.settings.password.error', (code) =>
      renderView({ error: failures[code] }),
    )
  })

  it('says a refusal that concerns no field above the form, and holds the save the flow does not take', () => {
    renderView({ error: 'data:RATE_LIMITED', can: () => false })

    expect(screen.getByTestId('user.settings.password.error').getAttribute('data-code')).toBe(
      'rate-limited',
    )
    expect(
      (screen.getByTestId('user.settings.password.save-button') as HTMLButtonElement).disabled,
    ).toBe(true)
  })

  it('asks the flow about the save with the three passwords it holds', () => {
    const can = vi.fn(() => true)

    renderView({
      values: { current: 'Secret-old1', password: 'Secret-new1', confirmation: 'Secret-new1' },
      can,
    })

    expect(can).toHaveBeenCalledWith({
      type: 'user.settings.password.save-button',
      currentPassword: 'Secret-old1',
      password: 'Secret-new1',
      confirmation: 'Secret-new1',
    })
  })
})
