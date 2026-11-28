# Checklists

Each list runs in the order of work: the model, the screen file, the scenario, then the code
and the tests. The rule: `.cursor/rules/ui-contract.mdc`; the examples: `patterns.md`.

## A new screen or a new area of a screen

1. **The model.** The entities the screen shows and changes are in
   `contract/domain/model.schema.json` with their fields and actions; an action of the platform is
   in the `actions` of `contract/domain/platform.yaml`. Every action, a new one included, says
   under `changes` the reads it changes (`[]` for none): its schema refuses one without it.
2. **The name.** The screen name is a row of "Screen names in use" in
   `contract/vocabulary.md`, added in the same change.
3. **The screen file** `contract/domain/screens/<pathname>.yaml`, named by its first binding's path
   (nested segments as folders), the editor hint on its first line, keys in the order `id`,
   `title`, `description` (what the screen is for), `flag`, `bindings`, `entry`.
4. **The routes.** `bindings` in TanStack Router's format: `path`, `guard`, `roles`,
   `params` and `search` as flat JSON Schemas, `history`, `retain`. A state a test opens
   directly (a tab, a filter, a selection) is a path or search parameter, so the route is its
   address. A path parameter carries `examples`, fake values it accepts
   (`examples: [ org_01hzx9k2 ]`), so the binding's example link is concrete (one whose
   schema no value can be built for must); check it with `bun run contract:routes`. `roles`
   are the roles the route serves: an account that holds none gets the not-found screen at
   the same address, after the `guard` and before the search is read. A route that must not
   show itself to a guest leaves `guard` out and names no `guest`; a link to a route is seen
   by no device the route refuses: the restrictions above it (its own `roles`, those of a
   container it is declared under, and the roles its screen serves) together admit only
   devices the route serves. A link bound to one route takes that route's roles by itself when
   the route admits fewer devices than its screen serves, the frame included, and written
   roles that admit exactly those are refused (`contract/REFERENCE.md#rule-link-roles`).
5. **The root.** A container that scopes the screen: a page `status`, a `form` or a
   `section`.
6. **The controls.** Every control a test or an agent drives (button, link, input,
   textarea, select, switch, tab), each with the `binding` it runs or shows.
7. **The lists.** The container (`list` or `table`); every entry (`item` or `row`) with
   `dataId`, and its row states when an entry differs or changes in place; the controls of
   an entry; the cells a test reads. A choice that is not an entity has `dataValue` (a select's
   is derived from its kind from version 4), and each fixed value is a row of "Choice values".
   A list read from a platform action says its `source`: its `params` from the route's search or constants, and `paged: true` with the
   action's `paged: { sizes, default }` and the route's `page` and `size` when it pages (the
   parts it derives are never written; pattern 17). Each action, of the platform or of the
   model, that changes what that source answers names it under its `changes`. Then every
   invoke of the screen (a region `by` its button included) whose action changes it, or whose
   `input` takes one of its entries or a value its `params` take, reads it on each branch of
   its `onDone` (`read: <list>`) or says `read: false`; `contract:check` refuses a branch that
   does neither.
8. **The dialogs.** Each one a `ConfirmDialog` mounted with its own `testId` and `code`,
   its buttons, which its kind derives (before version 4 it lists them in `derived`).
9. **The messages.** Every `error`, `message` and notice a test asserts, with its `codes`,
   each code a row of "Codes".
10. **The states.** `data-state` on every container whose data arrives after the page; the
    screen's `states` say what each state shows.
11. **The rest of the screen.** `entry` (the anchors a test starts from, alternatives by
    state included), the `flow` (an XState machine config: its states, per event on an
    anchor the transition with its `target`, `guard` and effects `show`, `clear`, `read` and `navigate`, an
    `invoke` state per action with its `onDone` and `onError`, the screen's independent
    areas as the regions of a parallel state, each event in one area, an anchor only some
    states render in `meta.renders` of each of them, the anchors under it coming with it;
    `contract:check` runs it in XState) and the `wireframe` (the default state as an
    aria snapshot).
12. **The scenario.** At least one file under `tests/e2e/scenarios/<entity>/base/` that opens
    the screen, written from the contract alone, on the contract trunk. Then the review of
    `.cursor/rules/ui-contract.mdc`: the contract diff to the developer, the OK on the card,
    and the take onto the feature's branch.
13. **The code**, after the OK; `bun run e2e:scaffold <id>` writes the scenario's test. The
    module route equals the binding (`routes-contract.spec.ts`) and the router round-trips it
    (`routes-router.spec.ts`); the view renders exactly the anchors of the file. An element
    two render paths draw is one `<NAME>_TEST_ID` constant; an icon-only control has an
    `aria-label` from a translation key.
14. **The checks.** `contract:check`, `contract:check:sources`, `contract:check:consumers`,
    `e2e:coverage`, then `contract:coverage --unmarked` (nothing unmarked) and
    `contract:coverage --write`, which `contract:coverage:check` then finds current.
15. **The hand-off.** The output of `bun run contract:diff main` (`templates.md`).

## A new field or action of an entity

1. **The model.** A field goes into the entity's `properties` with its `x-perch` (`readonly`,
   `record`, `crdt`); an action into `x-perch.actions` with its parameters and, under
   `changes`, which every action writes, the platform actions a list takes as its `source`
   whose answer differs once it succeeds (`[]` for none), and the roles that may run it into
   `can`.
2. **Unbound first.** `bun run contract:coverage` lists the new field or action as
   `unbound`: the contract knows it, no screen shows it yet.
3. **The screen file.** An anchor binds it: `binding: { model: <entity>.<field> }`, or
   `{ action: <entity>.<action>, params: { ... } }` with each parameter naming the anchor
   whose value it takes. The codes of its failures go into the anchor's `codes` and the
   vocabulary's "Codes"; its event goes into the `flow` as a transition into a state that
   invokes the action, whose `onError` shows those codes on the anchor that carries them, and
   whose `onDone` reads each list of the screen it holds (one whose source its `changes`
   names, or one of whose entries or source's params its `input` takes), or says `read:
   false`.
4. **The scenario.** A step that uses it and an expected result with a code, a state or a
   value, in brackets.
5. **The code and the tests.** The view renders the anchor; the database side follows its own
   rules (the router `process-check-rules-skills.mdc` points to them). The test asserts the
   code, state or value.
6. **The measure.** `bun run contract:coverage --write` now shows the field or the action
   bound. One left unbound on purpose (an internal id, a creation time) needs no anchor.
7. **The checks and the hand-off** as for a new screen.

## An activity across screens

1. **The model.** What the activity carries from screen to screen and is a field of an
   entity is in `contract/domain/model.schema.json`; what is not (the account signed in) is only
   named in the activity's `data`.
2. **The screens' flows.** Every screen the activity visits has its screen file, and each
   step from one screen to the next is already there: a transition on an anchor whose flow
   reaches a `navigate` to the next screen's path (in its actions, on leaving a state or
   entering one, or after an invoke's `onDone` or `onError`), or a link with
   `binding: { route: <path> }`. A
   step the screens cannot take yet goes into their flows first, never into the activity.
3. **The activity file** `contract/domain/activities/<id>.yaml`, named by its id, the editor hint on
   its first line, keys in the order `id`, `title`, `description`, `roles`, `data`,
   `initial`, `meta`, `states`. A state is a visit to a screen: a dot-free name (`sign-in`,
   `signed-out`), `meta: { screen: <screen id>, address: { path: <a binding of it> } }` on
   one line, `type: final` where the activity ends; one screen may be visited by several
   states. Its `on` lists the anchors of that screen or of the frame that lead to another
   visit, each with its `target`, a `guard` of `meta.guards` when only some cases lead there,
   and a `description`; no effects and no `invoke`.
4. **The scenarios.** Each scenario that walks the activity names it in its front matter,
   `activity: <id>` after `tags`, and names in brackets, in a step, the anchor of each
   transition it takes, after the route of the state it leaves; with several devices, each
   step opens with `On device X,`.
5. **The checks.** `contract:check` holds the activity to the screens and runs it in
   XState, and `bun run contract:coverage` shows how many of its transitions the
   scenarios walk; the area branch writes it into the note (`--write`) with the
   implementation.
6. **The hand-off** as for a new screen.

## Rewriting a component

1. **Before.** Note the anchors it renders (`git grep` its literals; on the dev stand,
   `window.__perch.ui.anchors()`). The goal is an empty contract diff.
2. **The same elements.** Every anchor stays on the same semantic element; a wrapper that
   goes hands its anchor to the element that stays, never to a new wrapper.
3. **The same forms.** `testId` stays an ordinary prop, derived names stay on `testIdFor`, a
   shared constant stays shared, and a coverage-ignore marker stays right before its element.
4. **After.** `contract:check:sources` passes with no anchor left unrendered,
   `contract:coverage --unmarked` lists no new control, and `bun run contract:diff main`
   prints `contract changes: none`, or the hand-off names each rename with its reason and
   the scenarios and tests changed with it.

## After a merge

A merge can bring controls without anchors, routes the screen files do not describe and
messages without codes, and a conflict resolution can drop an anchor while it keeps the
incoming change.

1. **The conflicts.** Keep the incoming change and the contract attributes of both sides:
   `data-testid`, `data-id`, `data-value`, `data-state`, `data-code`, `aria-label` and the
   coverage-ignore markers. An anchor a resolution dropped is a removal, not a merge detail.
2. **The contract files.** Both sides' screen files, vocabulary rows and model entries are
   kept; the checks then say what does not hold together.
3. **The checks.** The three contract checks and `e2e:coverage`; `bun run contract:diff
   HEAD^1` lists what the merge brought into the contract, and a removed or renamed anchor is
   carried into the scenarios and the tests like any other.
4. **The coverage.** `bun run contract:coverage --unmarked`: every control the merge added
   gets an anchor declared in its screen file, or a marker with its reason.
5. **What came in.** New routes, search parameters, dialogs and messages of the incoming
   side are in the screen files, and its new messages have codes.
6. **The commits.** This audit follows the merge commit as any contract change, a kind per
   commit: the meta change when the merge brought one (the vocabulary's grammar, the tooling), on
   `feat/contract-first-pass` and landed first (the branches of the rule), the
   business change (the screen files, the model, the scenarios), on the contract trunk and
   taken from it after the developer's OK, then the implementation's (the attributes, the
   markers and the tests).

## Changing the coverage method

The counting lives in `packages/ui-contract/src/handoff/controls.ts` (`CONTROL_TAGS`,
`countControls`) and the markers in `packages/ui-contract/src/sources/ignore.ts`; "How it is
counted" in `contract/COVERAGE.md` describes both. A change to either changes what the note
means, so the same change:

1. runs `bun run contract:coverage --unmarked` before and after;
2. gives every element that entered or left the count an anchor or a marker with its reason;
3. updates "How it is counted" and the specs beside the code;
4. rewrites the block with `bun run contract:coverage --write`; `bun run check` fails a block
   left behind (`contract:coverage:check`).
