/**
 * The procedures of the request-reply entry held to the platform's actions (checks 2 to 6; check 1,
 * which binds every action once, is `platform-routes.spec.ts`'s). For each action a procedure
 * serves: its input takes the action's params with their bounds, exactly (2); it declares the
 * entry's codes and the action's, `failed` only where a fixture says why (3); its roles are the
 * action's, each one the gate judges (4); a caller without the role is refused and an operator's
 * valid call is done (5); and each bound of its params holds over HTTP on both sides, with the
 * answer the bound's code or the done call, exactly (6). Every length is derived from the
 * contract's resolved value. The cases are registered from the working tree's contract
 * (`procedureCases`); on a branch (`CONTRACT_AHEAD=1`) an action the branch added or changed is
 * left out, and held exactly at the full gate.
 */

import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { identityIdFactory, two_factorIdFactory } from '@workspace/ids'
import { CONTRACT_ROLES } from '@workspace/kernel'
import { ENTRY_CODES, REFUSAL_STATUS } from '@workspace/rpc'
import { attributedCodes, FIELD_CODE_SUFFIXES, loadContract } from '@workspace/ui-contract'
import { z } from '@workspace/zod'

import { actionsAhead } from './__fixtures__/actions-ahead'
import { expectedFacets, inputFacets } from './__fixtures__/input-facets'
import { type BoundProbe, procedureCases } from './__fixtures__/platform-bindings'
import { askProcedure, type ProcedureAnswer } from './__fixtures__/procedure-ask'
import { FAILED_DECLARED, type Input, PROCEDURE_SETUPS } from './__fixtures__/procedure-setups'
import { servedProcedures } from './__fixtures__/served-procedures'
import { type Account, openStand, type Stand } from './__fixtures__/stand'

const ROOT = join(import.meta.dirname, '../../..')
const { contract, problems } = loadContract(ROOT)

if (contract === undefined) {
  throw new Error(`the contract does not load: ${JSON.stringify(problems)}`)
}

const { platform } = contract.screens
const { actions, probes } = procedureCases(
  contract,
  actionsAhead({ contract, root: ROOT, env: process.env }),
)

/** The answer of a call that was done. */
const DONE = { status: 200 }

let stand: Stand
let operator: Account

// Opening the gateway takes a few embedded databases and sign-ups, slow on a busy host.
beforeAll(async () => {
  stand = await openStand()
  operator = await stand.operator()
}, 30_000)

afterAll(async () => {
  await stand.close()
})

/** The procedure the stand serves for `action`; the case fails when none serves it. */
const servedOf = (action: string) =>
  servedProcedures(stand.procedures).find((procedure) => procedure.action === action) ??
  expect.unreachable(`no procedure serves ${action}`)

/** The setup of `action`'s valid calls; the case fails when none is named. */
const setupOf = (action: string) =>
  PROCEDURE_SETUPS[action] ??
  expect.unreachable(`name a valid input of ${action} in PROCEDURE_SETUPS`)

/** `action` asked by the operator with `input`. */
const asked = (action: string, input: Input) => askProcedure(stand, action, input, operator)

/** A refusal's answer: its code with its status, declared. */
const refusal = (code: string) => ({
  status: REFUSAL_STATUS[code as keyof typeof REFUSAL_STATUS],
  code,
  defined: true,
})

/** `answer` as a probe compares it: its status, and its code and whether declared on a refusal. */
const outcomeOf = ({ status, code, defined }: ProcedureAnswer) =>
  status === 200 ? { status } : { status, code, defined }

describe('the procedures and the platform actions', () => {
  it('has procedures to hold to the platform', () => {
    expect(actions.length).toBeGreaterThan(0)
    expect(probes.length).toBeGreaterThan(0)
  })

  it.each(actions)('takes the params of %s, each with its bounds', (action) => {
    expect(inputFacets(servedOf(action).input)).toEqual(expectedFacets(action, contract))
  })

  it.each(actions)('declares the codes of %s', (action) => {
    const own = Object.keys(platform.actions[action]?.codes ?? {}).filter(
      (code) => code !== 'failed',
    )
    const failed = Object.hasOwn(FAILED_DECLARED, action) ? ['failed'] : []

    expect([...servedOf(action).errors].sort()).toEqual(
      [...new Set([...ENTRY_CODES, ...own, ...failed])].sort(),
    )
  })

  it.each(actions)('names the roles of %s, each one the gate judges', (action) => {
    const { roles } = servedOf(action)

    expect([...roles].sort()).toEqual([...(platform.actions[action]?.roles ?? [])].sort())
    expect(roles.filter((role) => role !== CONTRACT_ROLES.operator)).toEqual([])
  })

  it.each(actions)(
    'refuses %s to a caller without its role and does it for an operator',
    async (action) => {
      const setup = setupOf(action)
      const nobody = await stand.account()

      expect(
        outcomeOf(await askProcedure(stand, action, await setup.valid(stand), nobody)),
      ).toEqual(refusal('not-operator'))
      expect(outcomeOf(await asked(action, await setup.valid(stand)))).toEqual(DONE)
    },
  )
})

/** The code an action attributes to `param` past `limit`, when it attributes one. */
function attributedPast({ action, param, limit }: BoundProbe): string | undefined {
  const codes = attributedCodes(`platform.${action}`, platform)[param] ?? []
  // `rejected` names any constraint and `taken` none, so neither says what this bound is.
  const suffixes = FIELD_CODE_SUFFIXES.filter(
    ({ suffix, holds }) => suffix !== 'taken' && suffix !== 'rejected' && holds(limit.constraint),
  ).map(({ suffix }) => `-${suffix}`)

  return (
    codes.find((code) => suffixes.some((suffix) => code.endsWith(suffix))) ??
    codes.find((code) => code.endsWith('-invalid'))
  )
}

/**
 * What a probe of `probe`'s bound answers: past it, the code the action attributes to the param
 * for it, or `bad-request`; inside it, an id of no account `account-gone`, a factor of no factor
 * `two-factor-changed`, any other value the done call.
 */
function expectedOf(probe: BoundProbe, side: 'inside' | 'past') {
  if (side === 'past') {
    return refusal(attributedPast(probe) ?? 'bad-request')
  }

  if (probe.ref === 'id') {
    return refusal(probe.param === 'id' ? 'account-gone' : 'two-factor-changed')
  }

  return DONE
}

describe('the bounds of the procedures', () => {
  it.each(probes)(
    'holds $action $param to its $limit.name',
    async (probe) => {
      const { action, param, limit } = probe
      const setup = setupOf(action)
      const ask = async (value: string) =>
        outcomeOf(await asked(action, { ...(await setup.valid(stand)), [param]: value }))

      expect(await ask(limit.past)).toEqual(expectedOf(probe, 'past'))

      if (limit.inside !== undefined) {
        expect(await ask(limit.inside)).toEqual(expectedOf(probe, 'inside'))
      }
    },
    30_000,
  )
})

/** A param that names an issued record, with an id of the form that names none, and its answer. */
interface IssuedProbe {
  readonly action: string
  readonly param: string
  readonly unknown: string
  readonly code: string
}

/** The params that name an issued record, by action. */
const issued = actions.flatMap((action) =>
  Object.keys(platform.actions[action]?.params ?? {}).flatMap((param): IssuedProbe[] => {
    if (param === 'id') {
      return [{ action, param, unknown: identityIdFactory.create(), code: 'account-gone' }]
    }

    return param === 'factor'
      ? [{ action, param, unknown: two_factorIdFactory.create(), code: 'two-factor-changed' }]
      : []
  }),
)

describe('the records the procedures name', () => {
  it.each(issued)(
    'answers $action $param of the issued form that names no record $code',
    async ({ action, param, unknown, code }) => {
      const valid = await setupOf(action).valid(stand)

      expect(outcomeOf(await asked(action, { ...valid, [param]: unknown }))).toEqual(refusal(code))
    },
  )
})

/** The paged actions a procedure serves, with their page sizes. */
const paged = actions.flatMap((action) => {
  const sizes = platform.actions[action]?.paged?.sizes

  return sizes === undefined ? [] : [{ action, sizes: [...sizes] }]
})

/** The procedures that may refuse a mail past its allowance. */
const limited = actions.filter((action) =>
  Object.hasOwn(platform.actions[action]?.codes ?? {}, 'rate-limited'),
)

/** The procedures that take a ban's reason, with its longest. */
const reasoned = actions.flatMap((action) =>
  probes
    .filter((probe) => probe.action === action && probe.ref === 'ban-reason')
    .flatMap(({ param, limit }) =>
      limit.constraint.maxLength === undefined
        ? []
        : [{ action, param, maxLength: limit.constraint.maxLength }],
    ),
)

/** A page of accounts as a list answers it. */
const page = z.object({ accounts: z.array(z.unknown()), total: z.number().int().min(0) })

describe('the paging, the reason and the limits of the procedures', () => {
  it.each(paged)('holds $action to whole pages from 1', async ({ action }) => {
    const valid = await setupOf(action).valid(stand)

    for (const value of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      expect(outcomeOf(await asked(action, { ...valid, page: value }))).toEqual(
        refusal('bad-request'),
      )
    }

    expect(outcomeOf(await asked(action, { ...valid, page: 1 }))).toEqual(DONE)
  })

  it.each(paged)('holds $action to its page sizes', async ({ action, sizes }) => {
    const valid = await setupOf(action).valid(stand)

    for (const value of [Math.min(...sizes) - 1, Math.max(...sizes) + 1]) {
      expect(outcomeOf(await asked(action, { ...valid, size: value }))).toEqual(
        refusal('bad-request'),
      )
    }

    for (const value of sizes) {
      expect(outcomeOf(await asked(action, { ...valid, size: value }))).toEqual(DONE)
    }
  })

  it.each(paged)(
    'answers $action with no search every account, the page asked for',
    async ({ action, sizes }) => {
      const size = Math.min(...sizes)
      const total = await stand.accountTotal()
      const answer = await asked(action, { q: '', page: 1, size })
      const listed = page.parse(answer.json)

      expect(answer.status).toBe(200)
      expect(listed.total).toBe(total)
      expect(listed.accounts).toHaveLength(Math.min(total, size))
    },
  )

  it.each(reasoned)(
    'keeps the reason of $action trimmed: spaces around one of the longest',
    async ({ action, param, maxLength }) => {
      const valid = await setupOf(action).valid(stand)
      const reason = 'r'.repeat(maxLength)

      expect(outcomeOf(await asked(action, { ...valid, [param]: ` ${reason} ` }))).toEqual(DONE)

      const card = await asked('accounts.read', { id: valid['id'] })

      expect(card.json).toMatchObject({ account: { banReason: reason } })
    },
  )

  it.each(limited)(
    'refuses %s past its limit 429 rate-limited, saying when to ask again',
    async (action) => {
      const setup = setupOf(action)
      const first = await setup.valid(stand)
      const answers: ProcedureAnswer[] = []

      for (let n = 0; n < 10 && answers.at(-1)?.status !== 429; n += 1) {
        answers.push(await asked(action, n === 0 ? first : (setup.again?.(first, n) ?? first)))
      }

      const last = answers.at(-1) ?? expect.unreachable('a call')

      expect(answers.slice(0, -1).map(outcomeOf)).toEqual(answers.slice(0, -1).map(() => DONE))
      expect(answers.length).toBeGreaterThan(1)
      expect(outcomeOf(last)).toEqual(refusal('rate-limited'))
      expect(
        z.strictObject({ retryAfter: z.number().int().min(1) }).safeParse(last.data).success,
      ).toBe(true)
    },
    30_000,
  )
})
