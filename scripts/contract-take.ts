/**
 * Holds a business commit on an area branch to the form of a take from the contract trunk. The UI
 * contract's business layer (`isBusinessFile`: the domain files, the vocabulary, the scenarios) is
 * modelled on `contract/trunk`, and an area branch takes a card's trunk commits as one commit,
 * `<type>(contract): <the card's goal>`, with the trailer `Taken-from: contract/trunk <commits>
 * <cards>` as its last paragraph: the commits oldest first, each a commit or a run
 * `<first>^..<last>` as `git log` reads it. A business commit the rules let the branch write itself
 * (the last one of a rename or a removal, a feature begun there before the trunk, an amendment the
 * developer allows there) carries `Written-on-branch: <cards>` instead. Nothing else on the branch
 * names the `contract` scope, so `git log main..<branch> -E --grep='^[a-z]*\(contract\):'` lists
 * every contract change of the branch, and `--grep='^Taken-from:'` its takes.
 *
 * A commit that changes the business layer without that form fails, naming the files, and so does
 * one in that form that stages any other file, names its source in no trailer or in two, or
 * writes a trailer git does not read as one. A take's commits must lie on the trunk's own line
 * (its first parents since `main`), a run's first not after its last and each before the next,
 * and every file the take stages must be one they change: what the take needs beyond them goes to
 * the trunk under the card, taken as one more commit. A conflict resolved in a file they change
 * passes. A commit that stages nothing, apart from an amend, is judged by its message. Whether the
 * commit amends and how git cleans its message up are read from the `git commit` running the hook
 * (`takes/command.ts`): an amend is judged as the whole commit it leaves, against HEAD's parent,
 * the amend of a merge passing as the merge it stays, and the message as git records it.
 * Commits on the trunk, the engine's branch and an experiment, on a detached HEAD, and a merge
 * pass at once; a commit whose branch, files or message git cannot tell fails.
 *
 * A commit on `main` is judged as a landing instead (`takes/squash.ts`), against its parent:
 * `main`'s HEAD, or, for an amend, the commit under the one it replaces. A merge fails, and any
 * other commit must be the squash of one branch's tip, with exactly one `Squashed-from: <branch>
 * (<tip>) [<cards>]` trailer naming a branch that exists by its exact ref and a tip that is its
 * tip or an ancestor of it, the parent under the tip, and the tree of the tip, which differs from
 * the parent's. Then every commit of the branch's round (the tip's commits that are neither on
 * the parent nor under the tip an earlier landing names, merges left out) is judged by the take
 * rules as git recorded it, so a recorded commit that breaks them stops the squash even when its
 * own hook was skipped. The trunk and experiments never land, and the engine's branch is bound
 * by the trailer like any branch but its round is not judged. `--round [<branch>]` prints that
 * verdict for a branch (the checked-out one by default) without writing anything, refusing first
 * a branch whose name is no area branch's, as its landing would. The check sees
 * only a commit that runs the commit-msg hook: a change of `main` that runs none (a
 * fast-forward, a plain cherry-pick or revert, a rebase, `--no-verify`) goes unseen.
 *
 * Usage: bun run scripts/contract-take.ts <the message file>, from the commit-msg hook;
 * bun run scripts/contract-take.ts --round [<branch>] by hand.
 */

import { headRef } from './gates/tree.ts'
import { git, merging, stagedFiles } from './staged-commit.ts'
import {
  branchTip,
  commitCommand,
  landingRefusal,
  nameAtLanding,
  readMessage,
  roundOf,
  roundRefusal,
  takeRefusal,
  UNJUDGED_BRANCHES,
} from './takes/index.ts'

/** Branches whose commits are no area's: the trunk and the contract engine's branch. */
const OWN_LAYERS = new Set(['refs/heads/contract/trunk', 'refs/heads/feat/contract-first-pass'])

/** An experiment's business commits go to the trunk when it is split. */
const EXPERIMENTS = 'refs/heads/experiment/'

/** The branch every round lands on, and is judged against. */
const MAIN = 'refs/heads/main'

/**
 * What an amend's commit is judged against: HEAD's parent, the empty tree for a first commit, or
 * `merge` for a merge, which stays one; undefined when git cannot tell.
 */
function amendBase(): string | undefined {
  const parents = git(['rev-list', '--parents', '-n', '1', 'HEAD'])

  if (parents.status !== 0) {
    return undefined
  }

  const [, first, second] = parents.out.trim().split(' ')

  if (second !== undefined) {
    return 'merge'
  }

  if (first !== undefined) {
    return first
  }

  const empty = git(['hash-object', '-t', 'tree', '--stdin'], '')

  return empty.status === 0 ? empty.out.trim() : undefined
}

/**
 * Judges the round of `branch`, the checked-out one when none is named, against `main` as a
 * landing would, read-only, and prints the verdict: the refusal, or how many commits are in their
 * form.
 */
function round(branch: string | undefined): number {
  const head = branch === undefined ? headRef() : `refs/heads/${branch}`

  if (head === undefined) {
    console.error('contract take: git cannot tell the branch to judge.')

    return 1
  }

  if (!head.startsWith('refs/heads/')) {
    console.error('contract take: HEAD is on no branch; name the one to judge: --round <branch>.')

    return 1
  }

  const name = head.slice('refs/heads/'.length)
  const oid = branchTip(name)

  if (oid === undefined) {
    console.error(`contract take: git knows no branch ${name} in this clone.`)

    return 1
  }

  const misnamed = nameAtLanding(name)

  if (misnamed !== undefined) {
    console.error(`contract take: ${misnamed}`)

    return 1
  }

  if (UNJUDGED_BRANCHES.includes(name)) {
    console.log(`contract take: ${name} is the contract engine's branch; its round is not judged`)

    return 0
  }

  const judged = roundOf(oid, MAIN)

  if (typeof judged === 'string') {
    console.error(`contract take: on ${name}, ${judged}`)

    return 1
  }

  const refusal = roundRefusal(name, oid, MAIN, judged)

  if (refusal !== undefined) {
    console.error(refusal)

    return 1
  }

  console.log(
    `contract take: every commit of ${name} since its last landing (${judged.commits.length}) is in its form`,
  )

  return 0
}

/**
 * Judges the commit on `main` whose message is in `file` as a landing, read with the `git commit`
 * running the hook, and prints the refusal if any.
 */
function landing(file: string | undefined): number {
  const command = commitCommand()
  const message = file === undefined ? undefined : readMessage(file, command.cleanup)

  if (message === undefined) {
    console.error("contract take: git cannot read this commit's message.")

    return 1
  }

  const refusal = landingRefusal(message, command.amend)

  if (refusal === undefined) {
    return 0
  }

  console.error(refusal)

  return 1
}

function main(): number {
  const [first, second] = process.argv.slice(2)

  if (first === '--round') {
    return round(second)
  }

  const file = first
  const head = headRef()

  if (head === undefined) {
    console.error('contract take: git cannot tell the branch this commit is on.')

    return 1
  }

  if (head === MAIN) {
    return landing(file)
  }

  if (head === '' || OWN_LAYERS.has(head) || head.startsWith(EXPERIMENTS) || merging()) {
    return 0
  }

  const command = commitCommand()
  const base = command.amend ? amendBase() : 'HEAD'

  if (base === 'merge') {
    return 0
  }

  const files = base === undefined ? undefined : stagedFiles(base)
  const message = file === undefined ? undefined : readMessage(file, command.cleanup)

  if (files === undefined || message === undefined) {
    console.error(
      'contract take: git cannot list the files this commit stages, or read its message.',
    )

    return 1
  }

  const refusal = takeRefusal(head.slice('refs/heads/'.length), message, files)

  if (refusal === undefined) {
    return 0
  }

  console.error(refusal)

  return 1
}

process.exit(main())
