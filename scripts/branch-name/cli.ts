/**
 * Holds a commit on an area branch to the branch's name, `<kind>/<area>` (`form.ts`). A commit on
 * a branch whose name is out of that form fails, naming the branch, what is wrong with its name,
 * the form, and the rename that puts it right before the branch takes a commit; a merge does too,
 * since the hook git runs before an automatic merge's commit runs this one whole. A commit on
 * `main`, the contract trunk, an experiment or a detached HEAD passes at once. The branch is told
 * by its full ref, so a tag of the same name changes nothing, and a commit git cannot tell the
 * branch of fails.
 *
 * Usage: bun run scripts/branch-name/cli.ts, from the pre-commit hook.
 */

import { headRef } from '../gates/tree.ts'

import { nameRefusal } from './form.ts'

const HEADS = 'refs/heads/'

/** How a branch is put right: renamed before it takes a commit, cut from the old name's upstream. */
const RENAME =
  'Rename it before it takes a commit, a merge of main included: git branch -m <kind>/<area>, then git branch --unset-upstream <kind>/<area> where it tracks a remote branch, so that no push goes to the old name. Its copy on the remote under the old name stays, for the developer to delete.'

function main(): number {
  const head = headRef()

  if (head === undefined) {
    console.error('branch name: git cannot tell the branch this commit is on.')

    return 1
  }

  if (!head.startsWith(HEADS)) {
    return 0
  }

  const refusal = nameRefusal(head.slice(HEADS.length))

  if (refusal === undefined) {
    return 0
  }

  console.error(`branch name: ${refusal}\n${RENAME}`)

  return 1
}

process.exit(main())
