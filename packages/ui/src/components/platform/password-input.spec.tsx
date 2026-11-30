import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, describe, expect, it } from 'vitest'

import { PasswordInput } from '@workspace/ui/components/platform/password-input'
import { Form } from '@workspace/ui/components/ui/form'
import { FieldFactsProvider } from '@workspace/ui/field-facts'
import { UnsavedInputScope } from '@workspace/ui/unsaved-input'

// Without vitest globals, Testing Library cannot register its own cleanup.
afterEach(() => cleanup())

const input = () => screen.getByTestId('x.y.password-input') as HTMLInputElement
const eye = () => screen.getByTestId('x.y.password-input.visibility-button')

describe('PasswordInput', () => {
  it('hides what it holds at first, its eye offering to show it', () => {
    render(<PasswordInput testId="x.y.password-input" showLabel="Show" hideLabel="Hide" value="" />)

    expect(input().type).toBe('password')
    expect(eye().getAttribute('data-value')).toBe('show')
    expect(eye().getAttribute('aria-label')).toBe('Show')
    expect(eye().getAttribute('aria-pressed')).toBe('false')
  })

  it('shows what it holds as typed on a click of the eye, and hides it again on the next', async () => {
    render(
      <PasswordInput
        testId="x.y.password-input"
        showLabel="Show"
        hideLabel="Hide"
        defaultValue=""
      />,
    )

    await userEvent.type(input(), 'Secret-ann1')
    await userEvent.click(eye())

    expect(input().type).toBe('text')
    expect(input().value).toBe('Secret-ann1')
    expect(eye().getAttribute('data-value')).toBe('hide')
    expect(eye().getAttribute('aria-label')).toBe('Hide')

    await userEvent.click(eye())

    expect(input().type).toBe('password')
    expect(eye().getAttribute('data-value')).toBe('show')
  })

  it('keeps the eye enabled while the input is disabled, and outside the form it sits in', () => {
    render(
      <form onSubmit={() => expect.unreachable('the eye submits nothing')}>
        <PasswordInput
          testId="x.y.password-input"
          showLabel="Show"
          hideLabel="Hide"
          value=""
          disabled
        />
      </form>,
    )

    expect(input().disabled).toBe(true)
    expect((eye() as HTMLButtonElement).disabled).toBe(false)
    expect((eye() as HTMLButtonElement).type).toBe('button')
  })
})

describe('a PasswordInput its flow empties', () => {
  const field = (clears: number, value: string) => (
    <PasswordInput
      testId="x.y.password-input"
      showLabel="Show"
      hideLabel="Hide"
      value={value}
      onChange={() => {}}
      clears={clears}
    />
  )

  it('hides what it holds again at each new count of clears, the same input keeping the focus', async () => {
    const { rerender } = render(field(0, 'Secret-ann1'))
    const shown = input()

    await userEvent.click(eye())
    shown.focus()

    // A new value that is not the flow's clear keeps it shown, even once erased.
    rerender(field(0, ''))
    expect([input().type, eye().getAttribute('data-value')]).toEqual(['text', 'hide'])

    // The flow empties it: hidden again, the same input, still focused.
    rerender(field(1, ''))
    expect(input()).toBe(shown)
    expect([input().type, eye().getAttribute('data-value')]).toEqual(['password', 'show'])
    expect(document.activeElement).toBe(shown)
  })

  it('keeps the focus on its eye when the flow empties it while the eye has it', async () => {
    const { rerender } = render(field(0, 'Secret-ann1'))

    await userEvent.click(eye())
    const pressed = eye()

    expect(document.activeElement).toBe(pressed)

    rerender(field(1, ''))
    expect(eye()).toBe(pressed)
    expect(pressed.getAttribute('data-value')).toBe('show')
    expect(document.activeElement).toBe(pressed)
  })

  it.each([
    [
      'a pointer',
      (button: HTMLElement) => fireEvent.pointerDown(button),
      (button: HTMLElement) => fireEvent.click(button, { detail: 1 }),
    ],
    [
      'a key',
      (button: HTMLElement) => fireEvent.keyDown(button, { key: ' ' }),
      (button: HTMLElement) => fireEvent.click(button),
    ],
  ])(
    'stays hidden when the flow empties it during a press of the eye by %s that began on hide',
    async (_, begin, end) => {
      const { rerender } = render(field(0, 'Secret-ann1'))

      await userEvent.click(eye())
      expect(eye().getAttribute('data-value')).toBe('hide')

      // The press begins on hide, the flow empties the field, then the press ends.
      begin(eye())
      rerender(field(1, ''))
      end(eye())

      expect([input().type, eye().getAttribute('data-value')]).toEqual(['password', 'show'])

      // The next press, begun after the clear, works as ever.
      await userEvent.click(eye())
      expect(input().type).toBe('text')
    },
  )

  it('stays hidden, the next value typed too, when the flow empties it while a key held on the eye repeats', () => {
    const { rerender } = render(field(0, 'Secret-ann1'))

    fireEvent.click(eye())
    expect(eye().getAttribute('data-value')).toBe('hide')

    // Space is held on hide: its first keydown, the flow's clear, the key's repeats, its release.
    fireEvent.keyDown(eye(), { key: ' ' })
    rerender(field(1, ''))
    fireEvent.keyDown(eye(), { key: ' ', repeat: true })
    fireEvent.keyDown(eye(), { key: ' ', repeat: true })
    fireEvent.click(eye())

    rerender(field(1, 'Secret-ann2'))
    expect([input().type, eye().getAttribute('data-value')]).toEqual(['password', 'show'])
  })

  // Native activation, which a test does not get: Enter clicks with its keydown, Space with its
  // release, and a pointer's click counts its presses (`detail` 1), a key's does not (0).
  const shownByPointer = () => {
    fireEvent.click(eye(), { detail: 1 })
    expect(eye().getAttribute('data-value')).toBe('hide')
  }

  it('acts once on a held Enter, never on its repeats, so a clear during it leaves the field hidden', () => {
    const { rerender } = render(field(0, 'Secret-ann1'))

    shownByPointer()

    // Enter is held on hide: its keydown hides it, the flow empties it, the key repeats.
    fireEvent.keyDown(eye(), { key: 'Enter' })
    fireEvent.click(eye())
    expect(eye().getAttribute('data-value')).toBe('show')
    rerender(field(1, ''))

    // A repeat the browser would make a click of is cancelled.
    expect(fireEvent.keyDown(eye(), { key: 'Enter', repeat: true })).toBe(false)
    fireEvent.keyUp(eye(), { key: 'Enter' })

    rerender(field(1, 'Secret-ann2'))
    expect([input().type, eye().getAttribute('data-value')]).toEqual(['password', 'show'])
  })

  it('keeps a held Space its own press through another key, so a clear during it leaves the field hidden', () => {
    const { rerender } = render(field(0, 'Secret-ann1'))

    shownByPointer()

    // Space is held on hide, the flow empties the field, Shift goes down and up, Space is released.
    fireEvent.keyDown(eye(), { key: ' ' })
    rerender(field(1, ''))
    fireEvent.keyDown(eye(), { key: 'Shift' })
    fireEvent.keyUp(eye(), { key: 'Shift' })
    fireEvent.click(eye())

    rerender(field(1, 'Secret-ann2'))
    expect([input().type, eye().getAttribute('data-value')]).toEqual(['password', 'show'])
  })

  it("keeps a held Space its own press through Enter's, so a clear during it leaves the field hidden", () => {
    const { rerender } = render(field(0, 'Secret-ann1'))

    shownByPointer()

    // Space goes down on hide, Enter hides it with its own press, the flow empties it, Space is released.
    fireEvent.keyDown(eye(), { key: ' ' })
    fireEvent.keyDown(eye(), { key: 'Enter' })
    fireEvent.click(eye())
    fireEvent.keyUp(eye(), { key: 'Enter' })
    rerender(field(1, ''))
    fireEvent.click(eye())

    rerender(field(1, 'Secret-ann2'))
    expect([input().type, eye().getAttribute('data-value')]).toEqual(['password', 'show'])
  })

  it('acts on a press of Space or Enter begun after the clear', () => {
    const { rerender } = render(field(0, 'Secret-ann1'))

    rerender(field(1, ''))

    fireEvent.keyDown(eye(), { key: ' ' })
    fireEvent.keyUp(eye(), { key: ' ' })
    fireEvent.click(eye())
    expect(eye().getAttribute('data-value')).toBe('hide')

    fireEvent.keyDown(eye(), { key: 'Enter' })
    fireEvent.click(eye())
    fireEvent.keyUp(eye(), { key: 'Enter' })
    expect(eye().getAttribute('data-value')).toBe('show')
  })

  it('lets a Space held while focus left the eye and came back press nothing, so a clear leaves the field hidden', () => {
    const { rerender } = render(field(0, 'Secret-ann1'))

    shownByPointer()

    // Space goes down on hide, focus leaves the eye and comes back with Space still held, the flow
    // empties the field, and the key repeats: a repeat the browser would arm a click with is cancelled.
    fireEvent.keyDown(eye(), { key: ' ' })
    fireEvent.blur(eye())
    fireEvent.focus(eye())
    rerender(field(1, ''))
    expect(fireEvent.keyDown(eye(), { key: ' ', repeat: true })).toBe(false)
    fireEvent.keyUp(eye(), { key: ' ' })
    expect([input().type, eye().getAttribute('data-value')]).toEqual(['password', 'show'])

    // A fresh press of Space acts as ever.
    fireEvent.keyDown(eye(), { key: ' ' })
    fireEvent.keyUp(eye(), { key: ' ' })
    fireEvent.click(eye())
    expect(eye().getAttribute('data-value')).toBe('hide')
  })
})

/**
 * A password the page holds in a form whose save waits for `onSubmit`, which the page's flow
 * empties: each clear sets the value back to empty and is counted, in one render.
 */
function SavedPassword(props: {
  readonly clears: number
  readonly onSubmit: () => Promise<boolean>
}) {
  const [value, setValue] = useState('')
  const [clearedAt, setClearedAt] = useState(props.clears)

  if (props.clears !== clearedAt) {
    setClearedAt(props.clears)
    setValue('')
  }

  return (
    <UnsavedInputScope>
      <Form onSubmit={props.onSubmit}>
        <PasswordInput
          testId="x.y.password-input"
          showLabel="Show"
          hideLabel="Hide"
          value={value}
          onChange={(event) => setValue(event.target.value)}
          clears={props.clears}
        />
        <button type="submit">save</button>
      </Form>
    </UnsavedInputScope>
  )
}

describe('a PasswordInput its flow empties after a save', () => {
  it('holds no unsaved input once the flow empties it and the save lands, erased while it ran', async () => {
    const user = userEvent.setup()
    let land: (saved: boolean) => void = () => expect.unreachable('nothing was submitted')
    const onSubmit = () =>
      new Promise<boolean>((settle) => {
        land = settle
      })
    const { rerender } = render(<SavedPassword clears={0} onSubmit={onSubmit} />)

    await user.type(input(), 'Secret-ann1')
    await user.click(screen.getByText('save'))
    await user.clear(input())

    rerender(<SavedPassword clears={1} onSubmit={onSubmit} />)
    await act(async () => land(true))

    expect(input().getAttribute('data-state')).toBeNull()

    await user.type(input(), 'x')
    expect(input().getAttribute('data-state')).toBe('unsaved')
  })
})

describe('a PasswordInput inside a provider of facts', () => {
  it('takes the limit and the need to be filled of its anchor and keeps its own type, shown or hidden', async () => {
    render(
      <FieldFactsProvider
        facts={{
          'x.y.password-input': { maxLength: 35, type: 'email', marksState: false, required: true },
        }}
      >
        <PasswordInput
          testId="x.y.password-input"
          showLabel="Show"
          hideLabel="Hide"
          defaultValue=""
        />
      </FieldFactsProvider>,
    )

    expect(input().maxLength).toBe(35)
    expect(input().required).toBe(true)
    expect(input().type).toBe('password')
    expect(input().className).not.toContain('border-warning')

    await userEvent.click(eye())
    expect(input().type).toBe('text')
  })
})
