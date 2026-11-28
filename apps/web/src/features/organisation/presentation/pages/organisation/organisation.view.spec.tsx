// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'

import { identityIdFactory, invitationIdFactory, noteIdFactory } from '@workspace/ids'
import { CONTRACT_ROLES, CONTRACT_VALUES } from '@workspace/kernel'

import { type TextValues, textWithValues } from '../../../../../contract-text.test-support'
import { expectEachCodeMarksItsField } from '../../../../../error-fields.test-support'
import { expectFieldFacts, renderWithFacts } from '../../../../../field-facts.test-support'
import en from '../../i18n/organisation.en.json'
import es from '../../i18n/organisation.es.json'

import {
  type CreateDraft,
  type InviteDraft,
  type MemberItem,
  type NoteItem,
  type OrganisationChoice,
  OrganisationView,
  type OrganisationViewProps,
  type ReceivedItem,
  type SentItem,
} from './organisation.view'
import { useOrganisationDraft } from './use-organisation-draft'

const acme: OrganisationChoice = { key: 'acme', name: 'Acme', role: CONTRACT_ROLES.member }
const acmeAdmin: OrganisationChoice = { ...acme, role: CONTRACT_ROLES.admin }
const globex: OrganisationChoice = { key: 'globex', name: 'Globex', role: CONTRACT_ROLES.member }

const hello: NoteItem = {
  id: noteIdFactory.create(),
  text: 'Hello',
  mine: true,
  editable: true,
  deletable: true,
}
const plans: NoteItem = {
  id: noteIdFactory.create(),
  text: 'Plans',
  mine: false,
  editable: false,
  deletable: false,
}
const agenda: NoteItem = { ...hello, id: noteIdFactory.create(), text: 'Agenda' }

const ann: MemberItem = {
  id: identityIdFactory.create(),
  email: 'ann@example.test',
  role: CONTRACT_ROLES.admin,
  removable: false,
}
const bea: MemberItem = {
  id: identityIdFactory.create(),
  email: 'bea@example.test',
  role: CONTRACT_ROLES.member,
  removable: true,
}

const toBea: SentItem = {
  id: invitationIdFactory.create(),
  email: 'bea@example.test',
  role: CONTRACT_ROLES.member,
}
const toCy: SentItem = {
  id: invitationIdFactory.create(),
  email: 'cy@example.test',
  role: CONTRACT_ROLES.admin,
}

const fromGlobex: ReceivedItem = {
  id: invitationIdFactory.create(),
  name: 'Globex',
  role: CONTRACT_ROLES.member,
}
const fromInitech: ReceivedItem = {
  id: invitationIdFactory.create(),
  name: 'Initech',
  role: CONTRACT_ROLES.admin,
}

/** The props the page's container gives, which the page here holds as the container holds them. */
type Held =
  | 'invite'
  | 'onInviteChange'
  | 'create'
  | 'onCreateChange'
  | 'newNote'
  | 'onNewNoteChange'

const NO_CREATE: CreateDraft = { key: '', name: '' }

/** The page with the fields of its forms held as its container holds them. */
function Page(props: Omit<OrganisationViewProps, Held>) {
  const [invite, setInvite] = useState<InviteDraft>({ email: '', role: CONTRACT_ROLES.member })
  const create = useOrganisationDraft(props.current?.key, NO_CREATE)
  const note = useOrganisationDraft(props.current?.key, '')

  return (
    <OrganisationView
      {...props}
      invite={invite}
      onInviteChange={setInvite}
      create={create.draft}
      onCreateChange={(draft) => create.change(() => draft)}
      newNote={note.draft}
      onNewNoteChange={(text) => note.change(() => text)}
    />
  )
}

function renderView(
  props: Partial<Omit<OrganisationViewProps, Held>> = {},
  locale: 'en' | 'es' = 'en',
) {
  const handlers = {
    onToggleCreate: vi.fn(),
    onCreate: vi.fn(() => Promise.resolve(true)),
    onSelect: vi.fn(),
    onAddNote: vi.fn(() => Promise.resolve(true)),
    onOpenEdit: vi.fn(),
    onEditNote: vi.fn(() => Promise.resolve(true)),
    onDeleteNote: vi.fn(),
    onInvite: vi.fn(() => Promise.resolve(true)),
    onRemoveMember: vi.fn(),
    onSetRole: vi.fn(),
    onCopy: vi.fn(),
    onRevoke: vi.fn(),
    onAccept: vi.fn(),
    onDecline: vi.fn(),
    onChooseDefaultLanguage: vi.fn(),
    onClearDefaultLanguage: vi.fn(),
  }
  const view = (more: Partial<Omit<OrganisationViewProps, Held>>) => (
    <Page
      organisations={[acme]}
      current={acme}
      notes={[hello, plans]}
      can={() => true}
      creating={false}
      editing={undefined}
      {...handlers}
      {...props}
      {...more}
    />
  )
  const { rerender } = renderWithFacts(view({}), { locale, es })

  return {
    ...handlers,
    rerender: (more: Partial<Omit<OrganisationViewProps, Held>>) => rerender(view(more)),
  }
}

const field = (testId: string) => screen.getByTestId(testId) as HTMLInputElement

/** Whether the create form is closed: hidden, with what was typed into it kept. */
const createHidden = () =>
  screen.getByTestId('organisation.create.form').closest('[hidden]') !== null

const type = (testId: string, value: string) =>
  fireEvent.change(field(testId), { target: { value } })

describe('OrganisationView without memberships', () => {
  it('says the account belongs to no organisation and offers to create one', () => {
    const { onCreate } = renderView({ organisations: [], current: undefined, notes: undefined })

    expect(screen.getByTestId('organisation.page.status').getAttribute('data-state')).toBe('empty')
    expect(screen.getByTestId('organisation.page.status').textContent).toBe(en['organisation.none'])
    expect(screen.getByTestId('organisation.create.form').tagName).toBe('FORM')
    expect(screen.getByText(en['organisation.create.title'])).toBeTruthy()
    expect(screen.getByLabelText(en['organisation.create.key'])).toBe(
      field('organisation.create.key-input'),
    )
    expect(
      screen.getByText(
        textWithValues({ en, es }, 'organisation.create.key-hint', {
          maxLength: CONTRACT_VALUES['organisation-key'].maxLength,
        }),
      ),
    ).toBeTruthy()

    type('organisation.create.key-input', 'acme')
    type('organisation.create.name-input', 'Acme')
    fireEvent.click(screen.getByTestId('organisation.create.submit-button'))

    expect(onCreate).toHaveBeenCalledWith({ key: 'acme', name: 'Acme' })
    expect(screen.queryByTestId('organisation.page.heading')).toBeNull()
    expect(screen.queryByTestId('organisation.notes.list')).toBeNull()
    expect(screen.queryByTestId('organisation.create.toggle-button')).toBeNull()
  })

  it('gives the key and the name what the contract says of them', () => {
    renderView({ organisations: [], current: undefined, notes: undefined })

    expect(expectFieldFacts(document.body)).toEqual(
      expect.arrayContaining(['organisation.create.key-input', 'organisation.create.name-input']),
    )
  })

  it('explains a key, a name or a creation the gateway refuses', () => {
    const { rerender } = renderView({ organisations: [], current: undefined, notes: undefined })
    const cases: ReadonlyArray<readonly [string, string, keyof typeof en]> = [
      ['organisation:KEY_INVALID', 'key-invalid', 'organisation.error.key-invalid'],
      ['key-invalid', 'key-invalid', 'organisation.error.key-invalid'],
      ['organisation:NAME_REQUIRED', 'name-required', 'organisation.error.name-required'],
      ['name-required', 'name-required', 'organisation.error.name-required'],
      ['organisation:NAME_TOO_LONG', 'name-too-long', 'organisation.error.name-too-long'],
      ['name-too-long', 'name-too-long', 'organisation.error.name-too-long'],
      ['invalid-key', 'failed', 'organisation.error.failed'],
      ['invalid-name', 'failed', 'organisation.error.failed'],
      ['key-taken', 'key-taken', 'organisation.error.key-taken'],
      ['rate-limited', 'rate-limited', 'organisation.error.rate-limited'],
      ['not-a-member', 'failed', 'organisation.error.failed'],
      ['data:OFFLINE', 'failed', 'organisation.error.failed'],
    ]

    const valuesOf: Readonly<Record<string, TextValues>> = {
      'organisation.error.key-invalid': {
        maxLength: CONTRACT_VALUES['organisation-key'].maxLength,
      },
      'organisation.error.name-too-long': {
        maxLength: CONTRACT_VALUES['organisation-name'].maxLength,
      },
    }

    for (const [refusal, code, key] of cases) {
      rerender({
        organisations: [],
        current: undefined,
        notes: undefined,
        errors: { create: refusal },
      })

      const error = screen.getByTestId('organisation.create.error')

      expect(error.getAttribute('data-code')).toBe(code)
      expect(error.textContent).toBe(textWithValues({ en, es }, key, valuesOf[key] ?? {}))
    }
  })

  it("marks the field each code concerns, as the screen's fields say, and no other", () => {
    const refusals: Readonly<Record<string, string>> = {
      'key-invalid': 'organisation:KEY_INVALID',
      'key-taken': 'key-taken',
      'name-required': 'organisation:NAME_REQUIRED',
      'name-too-long': 'organisation:NAME_TOO_LONG',
    }

    expectEachCodeMarksItsField('organisation.create.error', (code) =>
      renderView({
        organisations: [],
        current: undefined,
        notes: undefined,
        errors: { create: refusals[code] },
      }),
    )
  })

  it.each([
    ['organisation:KEY_INVALID', 'key-invalid', 'organisation.create.key-input'],
    ['key-invalid', 'key-invalid', 'organisation.create.key-input'],
    ['key-taken', 'key-taken', 'organisation.create.key-input'],
    ['organisation:NAME_REQUIRED', 'name-required', 'organisation.create.name-input'],
    ['name-required', 'name-required', 'organisation.create.name-input'],
    ['organisation:NAME_TOO_LONG', 'name-too-long', 'organisation.create.name-input'],
    ['name-too-long', 'name-too-long', 'organisation.create.name-input'],
  ])(
    'shows %s once, under the field it concerns and not beside Submit',
    (refusal, code, anchor) => {
      renderView({
        organisations: [],
        current: undefined,
        notes: undefined,
        errors: { create: refusal },
      })

      const errors = screen.queryAllByTestId('organisation.create.error')
      const error = errors[0]
      const control = field(anchor)
      const submit = screen.getByTestId('organisation.create.submit-button')

      expect(errors).toHaveLength(1)
      expect(error?.getAttribute('data-code')).toBe(code)
      expect(control.closest('[data-slot="field"]')?.contains(error ?? null)).toBe(true)
      expect(submit.closest('[data-slot="field"]')?.contains(error ?? null)).toBe(false)
      expect(
        control.compareDocumentPosition(error ?? control) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy()
    },
  )

  it.each([
    ['rate-limited', 'rate-limited'],
    ['data:OFFLINE', 'failed'],
  ])('shows the refusal of the form, %s, once beside Submit, marking no field', (refusal, code) => {
    renderView({
      organisations: [],
      current: undefined,
      notes: undefined,
      errors: { create: refusal },
    })

    const errors = screen.queryAllByTestId('organisation.create.error')
    const submit = screen.getByTestId('organisation.create.submit-button')

    expect(errors).toHaveLength(1)
    expect(errors[0]?.getAttribute('data-code')).toBe(code)
    expect(submit.closest('[data-slot="field"]')?.contains(errors[0] ?? null)).toBe(true)
    expect(document.querySelectorAll('[aria-invalid="true"], [data-invalid="true"]')).toHaveLength(
      0,
    )
  })
})

describe('OrganisationView of a member', () => {
  describe("the organisation's default language", () => {
    const anchors = [
      'organisation.settings.locale-select',
      'organisation.settings.clear-button',
      'organisation.settings.error',
    ]

    it('shows an admin its select, and the clear button only while a default is set', () => {
      const { rerender } = renderView({ current: acmeAdmin, organisations: [acmeAdmin] })

      expect(
        screen.getByTestId('organisation.settings.locale-select').hasAttribute('data-value'),
      ).toBe(false)
      expect(screen.queryByTestId('organisation.settings.clear-button')).toBeNull()

      rerender({ defaultLanguage: 'es' })

      expect(
        screen.getByTestId('organisation.settings.locale-select').getAttribute('data-value'),
      ).toBe('es')
      expect(screen.getByTestId('organisation.settings.clear-button')).toBeDefined()
    })

    it("shows the error of the admin's last refused change under the select", () => {
      renderView({
        current: acmeAdmin,
        organisations: [acmeAdmin],
        errors: { settings: 'organisation_settings:FORBIDDEN' },
      })

      expect(screen.getByTestId('organisation.settings.error').getAttribute('data-code')).toBe(
        'forbidden',
      )
    })

    it('shows a member none of it', () => {
      renderView({ defaultLanguage: 'es', errors: { settings: 'organisation_settings:FAILED' } })

      for (const anchor of anchors) {
        expect(screen.queryByTestId(anchor)).toBeNull()
      }
    })
  })

  it('shows the organisation, the role and its notes, oldest first', () => {
    renderView()

    expect(screen.getByTestId('organisation.page.heading').textContent).toBe('Acme')
    expect(screen.getByTestId('organisation.page.role-badge').getAttribute('data-value')).toBe(
      CONTRACT_ROLES.member,
    )
    expect(screen.getByTestId('organisation.page.role-badge').textContent).toBe(
      en['organisation.role.member'],
    )

    const items = within(screen.getByTestId('organisation.notes.list')).getAllByTestId(
      'organisation.notes.item',
    )

    expect(
      items.map((item) => within(item).getByTestId('organisation.notes.text-cell').textContent),
    ).toEqual(['Hello', 'Plans'])
    expect(items.map((item) => item.getAttribute('data-id'))).toEqual([hello.id, plans.id])
    expect(screen.getByTestId('organisation.notes.section').getAttribute('data-state')).toBe(
      'ready',
    )
    expect(screen.queryByTestId('organisation.page.status')).toBeNull()
    expect(screen.queryByTestId('organisation.page.current-select')).toBeNull()
  })

  it("says the organisations' data could not be opened when memberships are listed but none is current", () => {
    renderView({ organisations: [acme, globex], current: undefined, notes: undefined })

    // A membership whose database did not open on this device: the account is a member.
    expect(screen.getByTestId('organisation.page.status').getAttribute('data-state')).toBe('error')
    expect(screen.getByTestId('organisation.page.status').textContent).toBe(
      en['organisation.unavailable'],
    )
    expect(screen.queryByTestId('organisation.page.heading')).toBeNull()
    cleanup()

    renderView({ organisations: [acme], current: undefined, notes: undefined }, 'es')

    expect(screen.getByTestId('organisation.page.status').textContent).toBe(
      es['organisation.unavailable'],
    )
  })

  it('says when the organisation has no notes yet', () => {
    renderView({ notes: [] })

    const empty = screen.getByTestId('organisation.notes.empty-message')

    expect(empty.getAttribute('data-code')).toBe('no-notes')
    expect(empty.textContent).toBe(en['organisation.notes.empty'])
    expect(screen.getByTestId('organisation.notes.section').getAttribute('data-state')).toBe(
      'empty',
    )
    expect(screen.queryByTestId('organisation.notes.item')).toBeNull()
  })

  it('says the notes are being read until they are', () => {
    renderView({ notes: undefined })

    expect(screen.getByTestId('organisation.notes.section').getAttribute('data-state')).toBe(
      'loading',
    )
    expect(screen.queryByTestId('organisation.notes.list')).toBeNull()
    expect(screen.queryByTestId('organisation.notes.empty-message')).toBeNull()
  })

  it('adds a note and keeps what was typed for the page to empty', async () => {
    const { onAddNote } = renderView()

    expect(field('organisation.notes.new-textarea').placeholder).toBe(
      en['organisation.notes.placeholder'],
    )

    type('organisation.notes.new-textarea', 'New plan')
    fireEvent.click(screen.getByTestId('organisation.notes.add-button'))

    expect(onAddNote).toHaveBeenCalledWith('New plan')
    await act(() => Promise.resolve())

    expect(field('organisation.notes.new-textarea').value).toBe('New plan')
  })

  it('keeps a note that was refused in the field and explains why', async () => {
    const { onAddNote, rerender } = renderView()

    onAddNote.mockResolvedValueOnce(false)
    type('organisation.notes.new-textarea', '   ')
    fireEvent.click(screen.getByTestId('organisation.notes.add-button'))
    rerender({ errors: { notes: 'note:TEXT_REQUIRED' } })

    await act(() => Promise.resolve())

    expect(field('organisation.notes.new-textarea').value).toBe('   ')
    expect(screen.getByTestId('organisation.notes.error').getAttribute('data-code')).toBe(
      'text-required',
    )
    expect(screen.getByTestId('organisation.notes.error').textContent).toBe(
      en['organisation.error.text-required'],
    )

    rerender({ errors: { notes: 'note:TEXT_TOO_LONG' } })

    expect(screen.getByTestId('organisation.notes.error').getAttribute('data-code')).toBe(
      'text-too-long',
    )
    expect(screen.getByTestId('organisation.notes.error').textContent).toBe(
      textWithValues({ en, es }, 'organisation.error.text-too-long', {
        maxLength: CONTRACT_VALUES['note.text'].maxLength,
      }),
    )
  })

  it('gives the new note and the note being edited what the contract says of them', () => {
    renderView({ editing: hello.id })

    expect(expectFieldFacts(document.body)).toEqual(
      expect.arrayContaining([
        'organisation.notes.new-textarea',
        'organisation.notes.edit-textarea',
      ]),
    )
  })

  it('edits a note in place', () => {
    const { onOpenEdit, onEditNote, rerender } = renderView()
    const [first] = screen.getAllByTestId('organisation.notes.item')
    const item = first ?? expect.unreachable('a note item')

    fireEvent.click(within(item).getByTestId('organisation.notes.edit-button'))

    expect(onOpenEdit).toHaveBeenCalledWith(hello.id)

    rerender({ editing: hello.id })

    const input = within(item).getByTestId(
      'organisation.notes.edit-textarea',
    ) as HTMLTextAreaElement

    expect(input.value).toBe('Hello')

    fireEvent.change(input, { target: { value: 'Hello, all' } })
    fireEvent.click(within(item).getByTestId('organisation.notes.save-button'))

    expect(onEditNote).toHaveBeenCalledWith({ id: hello.id, text: 'Hello, all' })

    rerender({ editing: undefined })

    expect(within(item).queryByTestId('organisation.notes.edit-textarea')).toBeNull()
    expect(within(item).getByTestId('organisation.notes.text-cell').textContent).toBe('Hello')
  })

  it('shows one edit form, and drops what was typed into it when another note opens its own', () => {
    const { rerender } = renderView({ notes: [hello, agenda], editing: hello.id })

    expect(screen.getAllByTestId('organisation.notes.edit-textarea')).toHaveLength(1)

    type('organisation.notes.edit-textarea', 'Hello, all')
    rerender({ notes: [hello, agenda], editing: agenda.id })

    const [first, second] = screen.getAllByTestId('organisation.notes.item')

    expect(
      within(first ?? expect.unreachable('a note item')).getByTestId('organisation.notes.text-cell')
        .textContent,
    ).toBe('Hello')
    expect(field('organisation.notes.edit-textarea').value).toBe('Agenda')
    expect(
      within(second ?? expect.unreachable('a second note item')).getByTestId(
        'organisation.notes.edit-textarea',
      ),
    ).toBeTruthy()

    rerender({ notes: [hello, agenda], editing: hello.id })

    expect(field('organisation.notes.edit-textarea').value).toBe('Hello')
  })

  it("disables the controls the page's flow does not take now", () => {
    renderView({
      current: acmeAdmin,
      organisations: [acmeAdmin, globex],
      members: [ann, bea],
      sent: [toBea],
      received: [fromGlobex],
      can: (event) => event.type === 'organisation.notes.add-button',
    })

    for (const testId of [
      'organisation.notes.edit-button',
      'organisation.notes.delete-button',
      'organisation.invite.submit-button',
      'organisation.members.remove-button',
      'organisation.sent.copy-button',
      'organisation.sent.revoke-button',
      'organisation.received.accept-button',
      'organisation.received.decline-button',
      'organisation.create.toggle-button',
      'organisation.create.submit-button',
    ]) {
      expect((screen.getByTestId(testId) as HTMLButtonElement).disabled, testId).toBe(true)
    }

    expect(
      (screen.getByTestId('organisation.notes.add-button') as HTMLButtonElement).disabled,
    ).toBe(false)
    expect(
      screen.getByTestId('organisation.page.current-select').hasAttribute('data-disabled'),
    ).toBe(true)

    for (const select of screen.getAllByTestId('organisation.members.role-select')) {
      expect(select.hasAttribute('data-disabled')).toBe(true)
    }
  })

  it('shows "Yours" and the edit and delete buttons only on the notes the member may change', () => {
    renderView()

    const [first, second] = screen.getAllByTestId('organisation.notes.item')
    const mine = first ?? expect.unreachable('a note item')
    const others = second ?? expect.unreachable('a second note item')

    expect(within(mine).getByTestId('organisation.notes.mine-badge').textContent).toBe(
      en['organisation.notes.mine'],
    )
    expect(within(mine).getByTestId('organisation.notes.edit-button')).toBeTruthy()
    expect(within(mine).getByTestId('organisation.notes.delete-button').textContent).toBe(
      en['organisation.notes.delete'],
    )
    expect(within(others).queryByTestId('organisation.notes.mine-badge')).toBeNull()
    expect(within(others).queryByTestId('organisation.notes.edit-button')).toBeNull()
    expect(within(others).queryByTestId('organisation.notes.delete-button')).toBeNull()
  })

  it('deletes a note', () => {
    const { onDeleteNote } = renderView()

    fireEvent.click(screen.getByTestId('organisation.notes.delete-button'))

    expect(onDeleteNote).toHaveBeenCalledWith(hello.id)
  })

  it('explains a change the rules forbid', () => {
    renderView({ errors: { notes: 'note:FORBIDDEN' } })

    expect(screen.getByTestId('organisation.notes.error').getAttribute('data-code')).toBe(
      'forbidden',
    )
    expect(screen.getByTestId('organisation.notes.error').textContent).toBe(
      'Only the author or an administrator can change this note.',
    )
  })

  it('marks no field for a note refused, which concerns the form', () => {
    const refusals: Readonly<Record<string, string>> = {
      'text-required': 'note:TEXT_REQUIRED',
      'text-too-long': 'note:TEXT_TOO_LONG',
    }

    expectEachCodeMarksItsField('organisation.notes.error', (code) =>
      renderView({ errors: { notes: refusals[code] } }),
    )
  })

  it('starts the forms afresh when another organisation becomes current', () => {
    const { rerender } = renderView({ organisations: [acme, globex] })

    type('organisation.notes.new-textarea', 'Draft for Acme')
    rerender({ organisations: [acme, globex], current: globex, notes: [] })

    expect(screen.getByTestId('organisation.page.heading').textContent).toBe('Globex')
    expect(field('organisation.notes.new-textarea').value).toBe('')
  })

  it('keeps what was typed into the create form while its toggle closes and opens it', () => {
    const { onToggleCreate, rerender } = renderView({ organisations: [acme, globex] })
    const toggle = () => screen.getByTestId('organisation.create.toggle-button')

    fireEvent.click(toggle())

    expect(onToggleCreate).toHaveBeenCalledTimes(1)

    rerender({ organisations: [acme, globex], creating: true })
    type('organisation.create.key-input', 'initech')
    rerender({ organisations: [acme, globex], creating: false })

    expect(toggle().getAttribute('aria-expanded')).toBe('false')
    expect(createHidden()).toBe(true)

    rerender({ organisations: [acme, globex], creating: true })

    expect(toggle().getAttribute('aria-expanded')).toBe('true')
    expect(createHidden()).toBe(false)
    expect(field('organisation.create.key-input').value).toBe('initech')
  })

  it('starts the create form afresh when another organisation becomes current', () => {
    const { rerender } = renderView({ organisations: [acme, globex], creating: true })

    type('organisation.create.key-input', 'initech')
    rerender({ organisations: [acme, globex], current: globex, notes: [], creating: false })

    expect(createHidden()).toBe(true)
    expect(field('organisation.create.key-input').value).toBe('')
  })

  it('starts the forms afresh when another organisation becomes current, and not again when it is current once more', () => {
    const { rerender } = renderView({ organisations: [acme, globex], creating: true })

    type('organisation.notes.new-textarea', 'Draft for Acme')
    type('organisation.create.key-input', 'initech')
    rerender({ organisations: [acme, globex], current: globex, notes: [], creating: true })
    rerender({ organisations: [acme, globex], current: acme, creating: true })

    expect(field('organisation.notes.new-textarea').value).toBe('')
    expect(field('organisation.create.key-input').value).toBe('')
  })

  it('keeps what was typed into the create form once the creation is done, for the page to empty', async () => {
    const { onCreate } = renderView({ creating: true })

    type('organisation.create.key-input', 'globex')
    type('organisation.create.name-input', 'Globex')
    fireEvent.click(screen.getByTestId('organisation.create.submit-button'))

    await waitFor(() => expect(onCreate).toHaveBeenCalledWith({ key: 'globex', name: 'Globex' }))
    await act(() => Promise.resolve())

    expect(field('organisation.create.key-input').value).toBe('globex')
    expect(field('organisation.create.name-input').value).toBe('Globex')
  })

  it('keeps what was typed into the create form when the creation fails', async () => {
    const onCreate = vi.fn(() => Promise.resolve(false))

    renderView({ creating: true, onCreate })

    type('organisation.create.key-input', 'globex')
    type('organisation.create.name-input', 'Globex')
    fireEvent.click(screen.getByTestId('organisation.create.submit-button'))

    await waitFor(() => expect(onCreate).toHaveBeenCalledWith({ key: 'globex', name: 'Globex' }))
    await act(() => Promise.resolve())

    expect(field('organisation.create.key-input').value).toBe('globex')
    expect(field('organisation.create.name-input').value).toBe('Globex')
  })

  it('shows neither the members nor the invite form', () => {
    renderView({ members: [ann, bea] })

    expect(screen.queryByTestId('organisation.members.list')).toBeNull()
    expect(screen.queryByTestId('organisation.invite.email-input')).toBeNull()
    expect(screen.queryByTestId('organisation.invite.form')).toBeNull()
  })

  it('offers to create another organisation', () => {
    const { onCreate, rerender } = renderView()

    expect(createHidden()).toBe(true)

    rerender({ creating: true })
    type('organisation.create.key-input', 'globex')
    type('organisation.create.name-input', 'Globex')
    fireEvent.click(screen.getByTestId('organisation.create.submit-button'))

    expect(onCreate).toHaveBeenCalledWith({ key: 'globex', name: 'Globex' })
  })

  it('offers a choice between organisations when it belongs to several', async () => {
    const { onSelect } = renderView({ organisations: [acme, globex] })
    const select = screen.getByTestId('organisation.page.current-select')

    expect(select.textContent).toContain('Acme')
    expect(screen.getByLabelText(en['organisation.select'])).toBe(select)

    const user = userEvent.setup()

    await user.click(select)

    const options = await screen.findAllByTestId('organisation.page.current-select.option')

    expect(options.map((option) => option.getAttribute('data-value'))).toEqual(['acme', 'globex'])

    await user.click(await screen.findByRole('option', { name: 'Globex' }))

    expect(onSelect).toHaveBeenCalledWith('globex')
  })
})

describe('OrganisationView of an administrator', () => {
  it('shows the role and the members, and removes a member other than itself', () => {
    const { onRemoveMember } = renderView({
      current: acmeAdmin,
      organisations: [acmeAdmin],
      members: [ann, bea],
    })

    expect(screen.getByTestId('organisation.page.role-badge').getAttribute('data-value')).toBe(
      CONTRACT_ROLES.admin,
    )
    expect(screen.getByTestId('organisation.page.role-badge').textContent).toBe(
      en['organisation.role.admin'],
    )
    expect(screen.getByTestId('organisation.invite.form').tagName).toBe('FORM')

    const items = within(screen.getByTestId('organisation.members.list')).getAllByTestId(
      'organisation.members.item',
    )
    const [self, other] = items

    expect(items.map((item) => item.getAttribute('data-id'))).toEqual([ann.id, bea.id])

    expect(items.map((item) => item.textContent?.includes('@example.test'))).toEqual([true, true])
    expect(self?.textContent).toContain('ann@example.test')
    expect(
      within(self ?? expect.unreachable('ann')).queryByTestId('organisation.members.remove-button'),
    ).toBeNull()

    const remove = within(other ?? expect.unreachable('bea')).getByTestId(
      'organisation.members.remove-button',
    )

    expect(remove.textContent).toBe(en['organisation.members.remove'])

    fireEvent.click(remove)

    expect(onRemoveMember).toHaveBeenCalledWith(bea.id)
  })

  it('shows a role select on every member row, its own included, and no remove button on its own row', () => {
    renderView({ current: acmeAdmin, organisations: [acmeAdmin], members: [ann, bea] })

    const items = within(screen.getByTestId('organisation.members.list')).getAllByTestId(
      'organisation.members.item',
    )
    const selects = items.map((item) =>
      within(item).getByTestId('organisation.members.role-select'),
    )

    expect(selects.map((select) => select.getAttribute('data-value'))).toEqual([
      CONTRACT_ROLES.admin,
      CONTRACT_ROLES.member,
    ])
    expect(selects.map((select) => select.textContent)).toEqual([
      expect.stringContaining(en['organisation.role.admin']),
      expect.stringContaining(en['organisation.role.member']),
    ])

    for (const select of selects) {
      expect(select.getAttribute('aria-label')).toBe(en['organisation.members.role'])
    }
  })

  it('changes a role at once, choosing another option of the row select', async () => {
    const { onSetRole } = renderView({
      current: acmeAdmin,
      organisations: [acmeAdmin],
      members: [ann, bea],
    })
    const [, other] = screen.getAllByTestId('organisation.members.item')
    const user = userEvent.setup()

    await user.click(
      within(other ?? expect.unreachable('bea')).getByTestId('organisation.members.role-select'),
    )

    const options = await screen.findAllByTestId('organisation.members.role-select.option')

    expect(options.map((option) => option.getAttribute('data-value'))).toEqual([
      CONTRACT_ROLES.member,
      CONTRACT_ROLES.admin,
    ])

    await user.click(await screen.findByRole('option', { name: en['organisation.role.admin'] }))

    expect(onSetRole).toHaveBeenCalledWith(bea.id, CONTRACT_ROLES.admin)
  })

  it('shows the role the row is given: the one being set, or the one kept after a refusal', () => {
    const { rerender } = renderView({
      current: acmeAdmin,
      organisations: [acmeAdmin],
      members: [ann, { ...bea, role: CONTRACT_ROLES.admin }],
    })
    const roles = () =>
      screen
        .getAllByTestId('organisation.members.role-select')
        .map((select) => select.getAttribute('data-value'))

    expect(roles()).toEqual([CONTRACT_ROLES.admin, CONTRACT_ROLES.admin])

    rerender({ members: [ann, bea] })

    expect(roles()).toEqual([CONTRACT_ROLES.admin, CONTRACT_ROLES.member])
  })

  it('invites an email with the role member until another is chosen, and keeps what was typed for the page to empty', async () => {
    const { onInvite } = renderView({
      current: acmeAdmin,
      organisations: [acmeAdmin],
      members: [ann],
    })
    const select = screen.getByTestId('organisation.invite.role-select')

    expect(screen.getByLabelText(en['organisation.invite.email'])).toBe(
      field('organisation.invite.email-input'),
    )
    expect(expectFieldFacts(document.body)).toContain('organisation.invite.email-input')
    expect(select.getAttribute('data-value')).toBe(CONTRACT_ROLES.member)
    expect(select.getAttribute('aria-label')).toBe(en['organisation.invite.role'])

    type('organisation.invite.email-input', 'bea@example.test')
    fireEvent.click(screen.getByTestId('organisation.invite.submit-button'))

    expect(onInvite).toHaveBeenCalledWith('bea@example.test', CONTRACT_ROLES.member)
    await act(() => Promise.resolve())

    expect(field('organisation.invite.email-input').value).toBe('bea@example.test')
  })

  it('invites with the administrator role once it is chosen', async () => {
    const { onInvite } = renderView({
      current: acmeAdmin,
      organisations: [acmeAdmin],
      members: [ann],
    })
    const user = userEvent.setup()

    await user.click(screen.getByTestId('organisation.invite.role-select'))

    const options = await screen.findAllByTestId('organisation.invite.role-select.option')

    expect(options.map((option) => option.getAttribute('data-value'))).toEqual([
      CONTRACT_ROLES.member,
      CONTRACT_ROLES.admin,
    ])

    await user.click(await screen.findByRole('option', { name: en['organisation.role.admin'] }))

    expect(screen.getByTestId('organisation.invite.role-select').getAttribute('data-value')).toBe(
      CONTRACT_ROLES.admin,
    )

    type('organisation.invite.email-input', 'cy@example.test')
    fireEvent.click(screen.getByTestId('organisation.invite.submit-button'))

    expect(onInvite).toHaveBeenCalledWith('cy@example.test', CONTRACT_ROLES.admin)
  })

  it('explains an invite, a role change or a removal the gateway refuses', () => {
    const { rerender } = renderView({
      current: acmeAdmin,
      organisations: [acmeAdmin],
      members: [ann],
    })
    const cases: ReadonlyArray<readonly [string, string, keyof typeof en]> = [
      ['already-member', 'already-member', 'organisation.error.already-member'],
      ['email-invalid', 'email-invalid', 'organisation.error.email-invalid'],
      ['not-admin', 'not-admin', 'organisation.error.not-admin'],
      ['last-admin', 'last-admin', 'organisation.error.last-admin'],
      ['rate-limited', 'rate-limited', 'organisation.error.rate-limited'],
      ['clipboard:REFUSED', 'failed', 'organisation.error.failed'],
      ['self', 'failed', 'organisation.error.failed'],
    ]

    for (const [refusal, code, key] of cases) {
      rerender({ errors: { members: refusal } })

      const error = screen.getByTestId('organisation.invite.error')

      expect(error.getAttribute('data-code')).toBe(code)
      expect(error.textContent).toBe(en[key])
    }
  })

  it("marks the field each code concerns, as the screen's fields say, and no other", () => {
    const refusals: Readonly<Record<string, string>> = { 'email-invalid': 'email-invalid' }

    expectEachCodeMarksItsField('organisation.invite.error', (code) =>
      renderView({
        current: acmeAdmin,
        organisations: [acmeAdmin],
        members: [ann],
        errors: { members: refusals[code] },
      }),
    )
  })

  it('marks no field for a refusal that concerns the form', () => {
    renderView({
      current: acmeAdmin,
      organisations: [acmeAdmin],
      members: [ann],
      errors: { members: 'already-member' },
    })

    expect(screen.getByTestId('organisation.invite.error').getAttribute('data-code')).toBe(
      'already-member',
    )
    expect(document.querySelectorAll('[aria-invalid="true"], [data-invalid="true"]')).toHaveLength(
      0,
    )
  })

  it.each([
    ['email-invalid', true],
    ['already-member', false],
  ])(
    'shows %s once, under the email when it concerns it, beside Submit otherwise',
    (refusal, underEmail) => {
      renderView({
        current: acmeAdmin,
        organisations: [acmeAdmin],
        members: [ann],
        errors: { members: refusal },
      })

      const errors = screen.queryAllByTestId('organisation.invite.error')
      const error = errors[0] ?? screen.getByTestId('organisation.invite.form')
      const email = field('organisation.invite.email-input')
      const role = screen.getByTestId('organisation.invite.role-select')
      const follows = (before: Element, after: Element) =>
        Boolean(before.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING)

      expect(errors).toHaveLength(1)
      expect(email.closest('[data-slot="field"]')?.contains(error)).toBe(true)
      expect(follows(email, error)).toBe(true)
      // Under the email, before the role's select; or after the select, above Submit.
      expect(follows(error, role)).toBe(underEmail)
    },
  )

  it('lists the invitations not accepted yet, each with its email, its role, a copy and a revoke', () => {
    const { onCopy, onRevoke } = renderView({
      current: acmeAdmin,
      organisations: [acmeAdmin],
      members: [ann],
      sent: [toBea, toCy],
    })
    const list = screen.getByTestId('organisation.sent.list')
    const items = within(list).getAllByTestId('organisation.sent.item')
    const [first, second] = items

    expect(
      screen.getByRole('heading', { level: 2, name: en['organisation.sent.title'] }),
    ).toBeTruthy()
    expect(items.map((item) => item.getAttribute('data-id'))).toEqual([toBea.id, toCy.id])
    expect(
      items.map((item) => within(item).getByTestId('organisation.sent.email-cell').textContent),
    ).toEqual(['bea@example.test', 'cy@example.test'])

    const badges = items.map((item) => within(item).getByTestId('organisation.sent.role-badge'))

    expect(badges.map((badge) => badge.getAttribute('data-value'))).toEqual([
      CONTRACT_ROLES.member,
      CONTRACT_ROLES.admin,
    ])
    expect(badges.map((badge) => badge.textContent)).toEqual([
      en['organisation.role.member'],
      en['organisation.role.admin'],
    ])

    const copy = within(first ?? expect.unreachable('first')).getByTestId(
      'organisation.sent.copy-button',
    )
    const revoke = within(second ?? expect.unreachable('second')).getByTestId(
      'organisation.sent.revoke-button',
    )

    expect(copy.textContent).toBe(en['organisation.sent.copy'])
    expect(revoke.textContent).toBe(en['organisation.sent.revoke'])

    fireEvent.click(copy)
    fireEvent.click(revoke)

    expect(onCopy).toHaveBeenCalledWith(toBea.id)
    expect(onRevoke).toHaveBeenCalledWith(toCy.id)
  })

  it('lists one invitation as well as several', () => {
    renderView({
      current: acmeAdmin,
      organisations: [acmeAdmin],
      members: [ann],
      sent: [toBea],
    })

    expect(screen.getAllByTestId('organisation.sent.item')).toHaveLength(1)
  })

  it('shows no invitations while there are none, or before they are read', () => {
    const { rerender } = renderView({
      current: acmeAdmin,
      organisations: [acmeAdmin],
      members: [ann],
      sent: undefined,
    })

    expect(screen.queryByTestId('organisation.sent.list')).toBeNull()

    rerender({ sent: [] })

    expect(screen.queryByTestId('organisation.sent.list')).toBeNull()
    expect(screen.queryByText(en['organisation.sent.title'])).toBeNull()
  })
})

describe('OrganisationView of the invitations for the account', () => {
  it('lists them without a membership, above the create form, and accepts or declines one', () => {
    const { onAccept, onDecline } = renderView({
      organisations: [],
      current: undefined,
      notes: undefined,
      received: [fromGlobex, fromInitech],
    })

    expect(screen.getByTestId('organisation.page.status').getAttribute('data-state')).toBe('empty')

    const list = screen.getByTestId('organisation.received.list')
    const items = within(list).getAllByTestId('organisation.received.item')
    const [first, second] = items

    expect(
      screen.getByRole('heading', { level: 2, name: en['organisation.received.title'] }),
    ).toBeTruthy()
    expect(items.map((item) => item.getAttribute('data-id'))).toEqual([
      fromGlobex.id,
      fromInitech.id,
    ])
    expect(
      items.map((item) => within(item).getByTestId('organisation.received.name-cell').textContent),
    ).toEqual(['Globex', 'Initech'])
    expect(
      items.map((item) =>
        within(item).getByTestId('organisation.received.role-badge').getAttribute('data-value'),
      ),
    ).toEqual([CONTRACT_ROLES.member, CONTRACT_ROLES.admin])
    expect(
      screen.getByTestId('organisation.create.form').compareDocumentPosition(list) &
        Node.DOCUMENT_POSITION_PRECEDING,
    ).toBeTruthy()

    const accept = within(first ?? expect.unreachable('first')).getByTestId(
      'organisation.received.accept-button',
    )
    const decline = within(second ?? expect.unreachable('second')).getByTestId(
      'organisation.received.decline-button',
    )

    expect(accept.textContent).toBe(en['organisation.received.accept'])
    expect(decline.textContent).toBe(en['organisation.received.decline'])

    fireEvent.click(accept)
    fireEvent.click(decline)

    expect(onAccept).toHaveBeenCalledWith(fromGlobex.id)
    expect(onDecline).toHaveBeenCalledWith(fromInitech.id)
  })

  it('lists them for a member too, whose page shows no members and no invitations sent', () => {
    renderView({ received: [fromGlobex], sent: [toBea], members: [ann, bea] })

    expect(screen.getAllByTestId('organisation.received.item')).toHaveLength(1)
    expect(screen.queryByTestId('organisation.sent.list')).toBeNull()
    expect(screen.queryByTestId('organisation.members.list')).toBeNull()
  })

  it('shows no list while there are no invitations, or before they are read', () => {
    const { rerender } = renderView({ received: undefined })

    expect(screen.queryByTestId('organisation.received.list')).toBeNull()

    rerender({ received: [] })

    expect(screen.queryByTestId('organisation.received.list')).toBeNull()
    expect(screen.queryByText(en['organisation.received.title'])).toBeNull()
  })

  it('shows why an answer failed beside the list, and a failure alone when no list was read', () => {
    const { rerender } = renderView({
      received: [fromGlobex],
      errors: { received: 'invitation-gone' },
    })
    const cases: ReadonlyArray<readonly [string, string, keyof typeof en]> = [
      ['invitation-gone', 'invitation-gone', 'organisation.error.invitation-gone'],
      ['other-account', 'other-account', 'organisation.error.other-account'],
      ['already-member', 'already-member', 'organisation.error.already-member'],
      ['data:OFFLINE', 'failed', 'organisation.error.failed'],
    ]

    for (const [refusal, code, key] of cases) {
      rerender({ received: [fromGlobex], errors: { received: refusal } })

      const error = screen.getByTestId('organisation.received.error')

      expect(error.getAttribute('data-code')).toBe(code)
      expect(error.textContent).toBe(en[key])
      expect(screen.getAllByTestId('organisation.received.item')).toHaveLength(1)
    }

    rerender({ received: undefined, errors: { received: 'data:OFFLINE' } })

    expect(screen.getByTestId('organisation.received.error').getAttribute('data-code')).toBe(
      'failed',
    )
    expect(screen.queryByTestId('organisation.received.list')).toBeNull()

    rerender({ received: [fromGlobex], errors: {} })

    expect(screen.queryByTestId('organisation.received.error')).toBeNull()
    expect(screen.getByTestId('organisation.received.list')).toBeTruthy()
  })
})

describe('OrganisationView in Spanish', () => {
  it('speaks Spanish', () => {
    renderView({ organisations: [], current: undefined, notes: undefined }, 'es')

    expect(screen.getByTestId('organisation.page.status').textContent).toBe(es['organisation.none'])
    expect(screen.getByTestId('organisation.create.submit-button').textContent).toBe(
      es['organisation.create.submit'],
    )
  })

  it('speaks Spanish on the members, the invitations and the invitations for the account', () => {
    renderView(
      {
        current: acmeAdmin,
        organisations: [acmeAdmin],
        members: [ann, bea],
        sent: [toBea],
        received: [fromGlobex],
      },
      'es',
    )

    expect(screen.getByTestId('organisation.invite.submit-button').textContent).toBe(
      es['organisation.invite.submit'],
    )
    expect(screen.getByTestId('organisation.sent.copy-button').textContent).toBe(
      es['organisation.sent.copy'],
    )
    expect(screen.getByTestId('organisation.sent.revoke-button').textContent).toBe(
      es['organisation.sent.revoke'],
    )
    expect(screen.getByText(es['organisation.sent.title'])).toBeTruthy()
    expect(screen.getByText(es['organisation.received.title'])).toBeTruthy()
    expect(screen.getByTestId('organisation.received.accept-button').textContent).toBe(
      es['organisation.received.accept'],
    )
    expect(screen.getByTestId('organisation.received.decline-button').textContent).toBe(
      es['organisation.received.decline'],
    )
    expect(
      screen.getAllByTestId('organisation.members.role-select')[0]?.getAttribute('aria-label'),
    ).toBe(es['organisation.members.role'])
  })
})
