import { describe, expect, it } from 'vitest'

import { type AnchorDef, type Binding, formatProblem } from '../files'

import { accessProblems } from './access'
import type { Contract } from './contract'
import { anchorIn, sampleContract, screenIn } from './contract.fixture'

const printed = (contract: Contract): string[] => accessProblems(contract).map(formatProblem)

const SAMPLE = 'contract/domain/screens/sample/$key.yaml:1:'
const FRAME = 'contract/domain/screens/__root.yaml:1:'
const NOT_FOUND = 'contract/domain/screens/$.yaml:1:'
const CONSOLE = 'contract/domain/screens/console.yaml:1:'

/** A screen of one binding and the anchors given, appended to `contract` with its file. */
function addScreen(
  contract: Contract,
  file: string,
  id: string,
  binding: Binding,
  anchors: Record<string, AnchorDef> = {},
): void {
  contract.screens.screens.push({
    id,
    title: id,
    description: `The ${id} screen.`,
    bindings: [binding],
    flag: null,
    entry: [],
    anchors,
  })
  contract.screens.files = [...contract.screens.files, file]
}

/** The sample with the not-found screen at `/$`, serving every account, and the role operator. */
function sample(notFound: readonly string[] = ['guest', 'identity']): Contract {
  const contract = sampleContract()

  Object.assign(contract.vocabulary.roles, { identity: 'signed in', operator: 'operates' })
  addScreen(contract, 'contract/domain/screens/$.yaml', 'not-found', {
    path: '/$',
    roles: [...notFound],
    history: 'push',
  })

  return contract
}

/** Twenty-five roles of a console: more sets of them than a check may try one by one. */
const MANY_ROLES = Array.from({ length: 25 }, (_, index) => `role-${index + 1}`)

/** The sample with a console those roles alone open, at `/console`, and a frame link to it. */
function withWideConsole(linkRoles: readonly string[]): Contract {
  const contract = sample()

  Object.assign(
    contract.vocabulary.roles,
    Object.fromEntries(MANY_ROLES.map((role) => [role, `holds ${role}`])),
  )
  addScreen(contract, 'contract/domain/screens/console.yaml', 'console', {
    path: '/console',
    roles: [...MANY_ROLES],
    history: 'push',
  })
  Object.assign(screenIn(contract, 'app-shell').anchors, {
    'app-shell.console-link': {
      kind: 'link',
      binding: { route: '/console' },
      roles: [...linkRoles],
    },
  })

  return contract
}

/** The sample with a console only an operator opens, at `/console`. */
function withConsole(): Contract {
  const contract = sample()

  addScreen(contract, 'contract/domain/screens/console.yaml', 'console', {
    path: '/console',
    roles: ['operator'],
    history: 'push',
  })

  return contract
}

describe('accessProblems', () => {
  it('finds nothing in the sample with a not-found screen that serves every account', () => {
    expect(printed(sample())).toEqual([])
    expect(printed(withConsole())).toEqual([])
  })

  it('wants the binding at /$ to serve every account: guest and identity', () => {
    expect(printed(sample(['guest', 'member']))).toEqual([
      `${NOT_FOUND} bindings[0].roles: the binding at "/$" opens the not-found screen for every account: its roles name guest and identity`,
    ])
    expect(printed(sampleContract())).toEqual([
      `${FRAME} (root): no screen has a binding at "/$": an account a binding's roles miss gets that screen`,
    ])
  })

  it('refuses a guard that sends away an account its roles name', () => {
    const contract = sample()
    const [binding] = screenIn(contract, 'sample').bindings

    Object.assign(binding ?? {}, { guard: 'authenticated', roles: ['guest', 'member'] })
    addScreen(contract, 'contract/domain/screens/console.yaml', 'console', {
      path: '/console',
      guard: 'guest',
      roles: ['guest', 'identity', 'operator'],
      history: 'push',
    })

    expect(printed(contract)).toEqual([
      `${SAMPLE} bindings[0].guard: "authenticated" sends a guest to sign in, but its roles name guest: leave guest out of the roles, or the guard out`,
      `${CONSOLE} bindings[0].guard: "guest" sends a signed-in account to the profile, but its roles name identity, operator: a route for guests alone names guest alone`,
    ])
  })

  it("wants an anchor's roles among those of its screen's bindings, the frame aside", () => {
    const contract = sample()

    anchorIn(contract, 'sample.save-button').roles = ['member', 'operator']
    Object.assign(screenIn(contract, 'app-shell').anchors['app-shell.status'] ?? {}, {
      roles: ['operator'],
    })

    expect(printed(contract)).toEqual([
      `${SAMPLE} anchors["sample.save-button"].roles[1]: "operator" is a role of no binding of the screen (member)`,
    ])
  })

  it('shows a link to a route some roles alone open only to those roles', () => {
    const contract = withConsole()
    const link = (roles?: string[]): AnchorDef => ({
      kind: 'link',
      binding: { route: '/console' },
      ...(roles === undefined ? {} : { roles }),
    })

    Object.assign(screenIn(contract, 'app-shell').anchors, {
      'app-shell.bare-link': link(),
      'app-shell.mixed-link': link(['identity', 'operator']),
      'app-shell.console-link': link(['operator']),
      'app-shell.nav': { kind: 'nav', roles: ['identity'] },
      'app-shell.nav.console-link': link(),
    })
    Object.assign(screenIn(contract, 'sample').anchors, { 'sample.console-link': link() })

    expect(printed(contract)).toEqual([
      `${FRAME} anchors["app-shell.bare-link"]: a link to /console, which serves operator alone, names who sees it: roles`,
      `${FRAME} anchors["app-shell.mixed-link"].roles[0]: "identity" is shown a link to /console, which serves operator alone`,
      `${FRAME} anchors["app-shell.nav.console-link"].binding.route: "identity" is shown a link to /console, which serves operator alone`,
      `${SAMPLE} anchors["sample.console-link"].binding.route: "member" is shown a link to /console, which serves operator alone`,
    ])
  })

  it('shows every link only to devices its route serves, a route a guest or any account opens too', () => {
    const contract = sample()
    const link = (route: string, roles?: string[]): AnchorDef => ({
      kind: 'link',
      binding: { route },
      ...(roles === undefined ? {} : { roles }),
    })

    addScreen(contract, 'contract/domain/screens/welcome.yaml', 'welcome', {
      path: '/welcome',
      guard: 'guest',
      roles: ['guest'],
      history: 'push',
    })
    Object.assign(screenIn(contract, 'app-shell').anchors, {
      'app-shell.bare-welcome-link': link('/welcome'),
      'app-shell.guest-link': link('/welcome', ['guest']),
      'app-shell.signed-in-link': link('/welcome', ['identity']),
      'app-shell.not-found-link': link('/$'),
    })
    Object.assign(screenIn(contract, 'sample').anchors, { 'sample.welcome-link': link('/welcome') })

    expect(printed(contract)).toEqual([
      `${FRAME} anchors["app-shell.bare-welcome-link"]: a link to /welcome, which serves guest alone, names who sees it: roles`,
      `${FRAME} anchors["app-shell.signed-in-link"].roles[0]: "identity" is shown a link to /welcome, which serves guest alone`,
      `${SAMPLE} anchors["sample.welcome-link"].binding.route: "member" is shown a link to /welcome, which serves guest alone`,
    ])
  })

  it('holds a control that runs an action before it navigates only to a route some roles alone open', () => {
    const contract = withConsole()
    const control = (binding: AnchorDef['binding']): AnchorDef => ({ kind: 'button', binding })

    addScreen(contract, 'contract/domain/screens/welcome.yaml', 'welcome', {
      path: '/welcome',
      guard: 'guest',
      roles: ['guest'],
      history: 'push',
    })
    Object.assign(screenIn(contract, 'sample').anchors, {
      'sample.leave-button': control([{ action: 'platform.sign-out' }, { route: '/welcome' }]),
      'sample.welcome-button': control({ route: '/welcome' }),
      'sample.console-button': control([{ action: 'platform.sign-out' }, { route: '/console' }]),
      'sample.early-button': control([{ route: '/welcome' }, { action: 'platform.sign-out' }]),
      'sample.mixed-link': {
        kind: 'link',
        binding: [{ action: 'platform.sign-out' }, { route: '/welcome' }],
      },
    })

    expect(printed(contract)).toEqual([
      `${SAMPLE} anchors["sample.welcome-button"].binding.route: "member" is shown a link to /welcome, which serves guest alone`,
      `${SAMPLE} anchors["sample.console-button"].binding[1].route: "member" is shown a link to /console, which serves operator alone`,
      `${SAMPLE} anchors["sample.early-button"].binding[0].route: "member" is shown a link to /welcome, which serves guest alone`,
      `${SAMPLE} anchors["sample.mixed-link"].binding[1].route: "member" is shown a link to /welcome, which serves guest alone`,
    ])
  })

  it('sees a link through every container above it, by the roles a device holds together', () => {
    const contract = withConsole()
    const link = (roles?: string[]): AnchorDef => ({
      kind: 'link',
      binding: { route: '/console' },
      ...(roles === undefined ? {} : { roles }),
    })

    Object.assign(screenIn(contract, 'app-shell').anchors, {
      'app-shell.nav': { kind: 'nav', roles: ['operator'] },
      'app-shell.nav.section': { kind: 'section', roles: ['identity'] },
      'app-shell.nav.section.console-link': link(),
      'app-shell.wide-nav': { kind: 'nav', roles: ['identity', 'member', 'admin'] },
      'app-shell.wide-nav.console-link': link(),
      'app-shell.wide-nav.operator-link': link(['operator']),
      'app-shell.wide-nav.member-link': link(['member', 'operator']),
    })

    expect(printed(contract)).toEqual([
      `${FRAME} anchors["app-shell.wide-nav.console-link"].binding.route: "identity" is shown a link to /console, which serves operator alone`,
      `${FRAME} anchors["app-shell.wide-nav.member-link"].roles[0]: "member" is shown a link to /console, which serves operator alone`,
    ])
  })

  it('passes a link among many roles that names exactly those the route serves, at once', () => {
    expect(printed(withWideConsole(MANY_ROLES))).toEqual([])
  }, 1000)

  it('names the one role among many that a link shows and its route refuses, at once', () => {
    expect(printed(withWideConsole([...MANY_ROLES, 'viewer']))).toEqual([
      `${FRAME} anchors["app-shell.console-link"].roles[25]: "viewer" is shown a link to /console, which serves ${MANY_ROLES.join(', ')} alone`,
    ])
  }, 1000)
})
