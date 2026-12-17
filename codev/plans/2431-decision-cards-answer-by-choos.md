# Plan: Decision cards: answer by choosing

**Specification**: [codev/specs/2431-decision-cards-answer-by-choos.md](../specs/2431-decision-cards-answer-by-choos.md)

## Executive Summary

The spec's Approach 1. `rule()` gets one more result, `not-known`, in a wider `DecisionRuleResult`.
The card and its store get the new answer flow on top of that. The work goes in five commits, each
building on the one before:

1. **The contract.** Add the type, and have the two hosts that have the case answer with it. Until
   phase 2 the store shows a `not-known` exactly as it shows an `error` today, so nothing visible
   changes.
2. **The answer, in the store and the card.** The recommended word starts selected. The send
   button says what it sends. A press is sent once. While it is out, the words and the note are
   read-only. If no answer comes, the card says so, with Read again. All of this state lives in the
   store (`RulingState`), beside `submitting`, so a Machine row that closes loses none of it.
3. **The card's layout, keyboard and screen reader**, and `Ask its architect`. Markup, CSS, ARIA,
   and the question box behind its button.
4. **The lists, after a ruling.** The done line in a status region, and where the focus goes next,
   in the shared Decisions view and in the Machine list. Also the Machine rows' Esc and `Not sent`.
5. **Browser tests at 390 px then 1440 px, the pictures and the docs.**

The phases are commits in one PR. They are not meant to ship one at a time, but each leaves the
build green and every touched package's tests passing.

### Facts this plan rests on (read in the code)

- `DecisionsViewHost.rule(request): Promise<DecisionRulingResult>` (`packages/workspace-views/src/host.ts`).
  `ask()` shares `DecisionRulingResult` and keeps it.
- Tower's web host: `postDecisionRuling` → `postDecisions` → `requestDecisions` → `callDecisions`
  (`apps/web/src/lib/api.ts`). Every `error` that path returns is one of the spec's three no-answer
  cases: the fetch threw, the body is not JSON, or the JSON is neither the document nor a refusal.
  `fetchDecisions` and `postDecisionQuestion` go through the same path, so the mapping goes in
  `postDecisionRuling` alone, after the shared path has answered.
- The VS Code bridge: `written()` (`apps/vscode/src/workspace-views/decisions-bridge.ts`) maps
  `unreachable` and `unreadable` to `error`. The SDK's request helper reports a refused connection
  as `unreachable` with the error `Tower not running` (`packages/sdk/src/tower-client.ts`, the
  `isConnectionRefused` branch), and a timeout as `Request timeout`. `rule()` answers `error` on its
  own when the window is not connected.
- The store: `useRulingState(doc, gone, host: Pick<…,'rule'|'ask'|…>, onDocument, requests?)`
  (`components/decisions/rulingState.ts`). `reconcile()` skips items in `submitting`. `onSubmit`
  reads a throw as `error`. `freshDraft()` selects a word only for a task or information item with
  one word. `withDraft()` clears `submitting`.
- The card: `RulingForm` is a `<form onSubmit>`, so Enter on a radio submits it. Its
  `<fieldset disabled={submitting}>` loses the focus while a send is out. `AskForm` (its own
  `<form className="decisions-ask">`) is drawn above the ruling form. `data-codev-unsent` is set
  only from the stored draft's `word`, so a selection computed by the page has never set it.
  `HistoryCard` draws `DecisionCard` with `NO_RULINGS` and `NO_ACTIONS`.
- The parser marks the first option `recommended: true` whatever the kind (`parse.ts`). The card
  shows the badge only where `recommends(kind)` (decision, operational).
- What Tower writes under an item is the word, a blank line, then the comment's lines. The parsed
  `currentRuling` is those lines joined with LF and trimmed (`splice.ts`, `parse.ts` `joinTrimmed`).
  So "ruled with exactly what was sent" means `currentRuling === draftText(sent)` once `\r\n` and
  `\r` are read as `\n`.
- The Machine list: one `WorkspaceRulingScope` per workspace holds that workspace's store. Its cards
  are portaled into the rows' bodies, so React events from a card bubble to the scope, not to the
  row. The scope already reports held drafts upward through `onHolds` in a layout effect. The
  `<section>` has `tabIndex={-1}`. A `<div aria-live="polite">` holds the not-found line. The header
  count is `listCounts(view)` over the whole list, not the menu's narrowed one.
- Porch's implement checks run only in `packages/codev` (`.codev/config.json`: `npm run build` and
  `npm test` there). CI also runs `check-types` and `test` for `packages/workspace-views` and
  `apps/web`, and `check-types` and `test:unit` for `apps/vscode`. Every phase runs those itself,
  for each package it touches.
- `styles-tokens.test.ts` fails on any colour that is not a `--codev-wv-*` token. No host stylesheet
  overrides the card's classes (`decisions-choice`, `decisions-submit-btn` and the rest).

### Running tests

- **Suite slot.** Before each `porch done` (porch runs the `packages/codev` suite), and before any
  package's full suite, I ask the architect for the slot in one line, wait for "go", and check that
  the 1-minute load is under 30. One slot covers the package suites and porch's check, run back to
  back. Single test files run without a slot.
- **Playwright** (phase 5) runs only against throwaway Towers, through the existing configs, which
  refuse port 4100 and require `CODEV_AGENT_FARM_DIR` and `SHELLPER_SOCKET_DIR` in a scratch folder.
  Workspaces are `mkdtemp` folders, never the real `codev/state/pending-decisions.md`, and no live
  Machine Manager. Chromium is already in the local Playwright cache, so nothing is downloaded.
- **CI.** `dashboard-e2e.yml` is dispatched once, on the head that goes to the `pr` gate, and the
  run is named in the PR.

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "contract", "title": "Host contract: not-known from rule(), answered by Tower's web host and the VS Code bridge"},
    {"id": "answer", "title": "The answer: recommended word selected, a send button that names it, sending and not known with Read again"},
    {"id": "layout", "title": "Card layout, keyboard and screen reader, and Ask its architect"},
    {"id": "lists", "title": "After a ruling: the done line and the focus in both lists; the Machine rows' Esc and Not sent"},
    {"id": "browser", "title": "Browser tests at 390 then 1440 px, the pictures, and the docs in both trees"}
  ]
}
```

## Phase Breakdown

### Phase 1: Host contract

**Dependencies**: None

#### Objective

Give a host a way to say "sent, outcome not known", and have the two hosts in this repository that
have that case say it. Nothing a person sees changes yet.

#### Files to Create / Modify

- `packages/workspace-views/src/host.ts`: add `DecisionRuleResult = DecisionRulingResult | { kind: 'not-known'; message: string }`,
  with a doc comment giving the rule: `error` only for a failure known to have sent nothing,
  `not-known` for anything else that is neither the document nor a refusal, and a throw is read as
  `not-known`. `DecisionsViewHost.rule` returns `Promise<DecisionRuleResult>`. `ask` is unchanged.
- `packages/workspace-views/src/index.ts`: export the type `DecisionRuleResult`. `./host` exports it
  already, as a member of `host.ts`.
- `packages/workspace-views/src/components/decisions/rulingState.ts`: `onSubmit`'s result is typed
  `DecisionRuleResult`. A `not-known` goes down today's `error` branch: its message is shown under
  the form and the button is live again. Phase 2 replaces this.
- `apps/web/src/lib/api.ts`: `postDecisionRuling` returns `DecisionRuleResult` and turns the shared
  path's `error` into `not-known` with the same message. `fetchDecisions` and
  `postDecisionQuestion` are unchanged. Re-export the new type beside the other result types.
- `apps/vscode/src/workspace-views/decisions-bridge.ts`: `rule()` returns `DecisionRuleResult`.
  `unreachable` with the error `Tower not running` stays `error` (a refused connection sent nothing,
  #1950). Any other `unreachable`, and every `unreadable`, answers `not-known` with today's
  `unanswered()` text. Not connected stays `error`. `ask()` keeps `written()` as it is.
- `apps/vscode/src/workspace-views/messages.ts`: `DecisionsRuleResultMessage.result: DecisionRuleResult`.
- `apps/vscode/src/workspace-views/webview/decisions-host.ts`: `rule()` returns
  `Promise<DecisionRuleResult>`. A reply of the wrong type stays `error`; it is not a transport case.
- `apps/vscode/src/workspace-views/decisions-panel.ts`: types only, if the compiler asks for them.

#### Deliverables

- [ ] The type, exported from `.` and `./host`.
- [ ] The web host's and the bridge's rule mapping.
- [ ] Tests for both mappings, and for type compatibility.

#### Acceptance Criteria

- [ ] A host typed `rule(): Promise<DecisionRulingResult>` satisfies `DecisionsViewHost` with no
      change. Checked by `tsc` over a test file.
- [ ] Web host: a rule whose fetch throws, whose body is not JSON (a 401's text), or whose JSON is
      neither shape answers `not-known` with today's message. Document and refusal answer as today.
      Read and ask keep `error`.
- [ ] Bridge: `Request timeout`, a raw transport error (shown as `TRANSPORT_FAILED`) and `unreadable`
      answer `not-known`. `Tower not running` and not connected answer `error`. Ask is unchanged.
- [ ] Every touched package's `check-types` and tests pass, and porch's build and test checks pass.

#### Test Plan

- `apps/web/__tests__/fetchDecisions.test.ts` (`postDecisionRuling` block): the three no-answer
  cases now expect `{ kind: 'not-known', message }`. This is one of the two behaviour changes the
  spec names. New: `postDecisionQuestion` with a thrown fetch still answers `error`.
- `apps/vscode/src/__tests__/decisions-bridge.test.ts`: the `rule` timeout test expects
  `not-known` (the other behaviour change the spec names). New cases for `unreadable` (not-known)
  and `Tower not running` (error). The raw-transport-text test keeps its "no URL or port" assertion
  for rule's `not-known` message.
- `apps/vscode/src/workspace-views/webview/__tests__/decisions-host.test.ts`: a `not-known` rule
  result reaches the view unchanged.
- `packages/workspace-views/src/__tests__/decisions-api.test.ts` (#2155, the host-types file): a
  host object whose `rule` is typed `Promise<DecisionRulingResult>` is assigned to
  `DecisionsViewHost`, and `DecisionRuleResult` is imported from both entry points. `check-types`
  is the check.

### Phase 2: The answer

**Dependencies**: Phase 1

#### Objective

The issue's selection, button and "Sending, and after" table, in the store and the card.

#### Files to Create / Modify

- `packages/workspace-views/src/components/decisions/rulingState.ts`
  - `freshDraft(item)`: where `recommends(kind)`, the first option marked `recommended` is
    selected. A task or information item keeps today's only-word rule. Anything else starts with
    nothing selected. This stays a value computed on each render and stored nowhere, so it follows
    the item.
  - `RulingState` gains `notKnown: ReadonlyMap<string, NotKnown>`, where `NotKnown` is
    `{ sent: Draft; message: string; reading: boolean; readMessage?: string; flight: number }`.
    `sent` is the draft as pressed. The draft itself stays in `drafts`, unchanged, until the card is
    live again. `NO_RULINGS` gets an empty map.
  - **One send per press.** `onSubmit` ignores an item that is already in `submitting` or
    `notKnown`. Each press gets a flight number, kept in a ref by item id.
  - **The deadline** (`RULING_ANSWER_MS = 30_000`, exported for tests and not offered as a setting)
    starts just before `host.rule` is called, after any questions sent first (#2244). If the
    answer has not come by then, the item moves from `submitting` to `notKnown` with no message.
    The timers are cleared when the store unmounts.
  - **Results in time:**
    - `document`: as today.
    - `refused` / `error`: as today. The reason is shown under the words, and the draft is kept.
    - `not-known`: `notKnown` with the host's message.
    - A throw: `notKnown` with the thrown error's message.
  - **Late answers.** One that arrives after the deadline is taken only while
    `notKnown.get(id)?.flight` is still that flight and no read of its own is in flight. Then:
    - `document` → done.
    - `refused` / `error` → live again, with the reason.
    - `not-known` → nothing changes.

    Otherwise it is dropped.
  - **`onReadAgain(item)`** (a new `RulingHandlers` member, and a no-op in `NO_ACTIONS`):
    - It does nothing unless the item is not known and no read is in flight.
    - It sets `reading`, then calls `host.read()` and never `host.rule`.
    - A `document` goes to `onDocument`, then the item is judged against that document as a
      pressed read (below).
    - `not-found` / `error` / a throw: `reading: false`, with the read's message, and the card
      stays not known.

    The store's `host` pick gains `read`.
  - **Judging a not-known item.** One pure helper, `notKnownOutcome(doc, gone, id, sent)`, built
    on `draftTarget(doc, id, gone)` rather than a second list of reasons. It answers:
    - `done`: the target is `ruled`, and the item's `currentRuling` equals `draftText(sent)`, line
      endings aside.
    - A `HeldReason`: whatever other reason `draftTarget` gives.
    - `open`: `draftTarget` returns the item.

    `reconcile()` uses it for not-known items, alongside the `submitting` skip it has now. Done
    clears the draft and the `notKnown` entry. A reason holds the draft exactly as today and also
    clears the `notKnown` entry, so a later item with the same id can be sent. `open` changes
    nothing. A pressed Read again uses the same helper, except that `open` makes the card live with
    the draft as it was. Reconcile then clears a word that is no longer offered, as it does today.
    This is the only way a read makes a card live.
  - `onEdit` ignores an item that is sending or not known. It already makes a draft starting from
    `freshDraft`, so the first press of a word, including the one already selected, a Clear choice,
    or a keystroke in the note makes the owner's draft.
- `packages/workspace-views/src/components/decisions/DecisionCard.tsx` (`RulingForm`)
  - The ruling form becomes `<div className="decisions-form">`, with no `<form>` and no submit
    event. It keeps `data-codev-unsent` with today's rule.
  - Radios: `onClick` calls `onEdit` with the word, so a press of the already-selected word makes
    a draft, which `onChange` cannot do. While read-only (sending or not known), the click's
    default is prevented and arrow keys are prevented in `onKeyDown`, so the selection holds and
    the focus stays. The fieldset is never `disabled`.
  - `Clear choice` while read-only: `aria-disabled="true"` and inert, the same treatment as the
    send button. It stays in place, so nothing moves under the focus.
  - The send button: `Send "<word>"`, `Send note`, `Choose one` (`aria-disabled="true"`, focusable,
    inert), or `Sending…` (inert) while sending. An item with no options reads `Send note`, inert
    until the note has text. When not known, `Read again` takes its place: the same element and
    class, so the focus stays on it, `aria-disabled` while its read is in flight. It is
    `type="button"`, and its press calls `onSubmit` or `onReadAgain`.
  - Not known: `It is not known whether this was sent.` in a `role="alert"` element. Under it go the
    host's message, if any, and the failed read's message, if any.
  - The note: label `Optional note`, placeholder `Add a note, if you like`, `readOnly` while sending
    or not known. Ctrl or Cmd with Enter does what the button does, except during an IME
    composition. Enter alone is a new line.
  - The notice for a dropped word ends `Your note is kept.`
- Selector migrations (`Submit` → `Send "…"` / `Send note`, `Comment` → `Optional note`):
  - unit tests: `packages/workspace-views/src/__tests__/{DecisionsView.ruling,decisionsPieces,DecisionsView.ask,DecisionsView.focusItem,DecisionsView.host,DecisionsView.history,DecisionsView}.test.tsx`,
    `apps/web/__tests__/{DecisionsView.dashboard-host.test.tsx,machine/DecisionsPanel.test.tsx,machine/StuckSession.test.tsx}`,
    `apps/vscode/src/workspace-views/webview/__tests__/DecisionsApp.test.tsx`;
  - e2e, edited now, run in phase 5: `packages/codev/src/agent-farm/__tests__/e2e/{decisions-tab,spec-2045-machine-view,spec-2294-stuck,bugfix-2253-keyboard}.test.ts`.
  - Where it is used, `card.querySelector('form')` becomes `.decisions-form`
    (`DecisionsView.ruling.test.tsx`). On a `div` it would find `AskForm`'s `<form>`, and the
    `data-codev-unsent` assertions would pass for nothing.
- **Assertions that change with the new behaviour.** Mechanical, but there are many, and they are
  named here so the size of the phase is clear:
  - **Pre-selection.** On a fresh decision, `Submit` was disabled and nothing was checked:
    `decisions-tab.test.ts` (the first test), `DecisionsView.ruling.test.tsx` (the writable-cards,
    clear and option-removed tests), and `decisionsPieces.test.tsx`. These now assert the
    recommended word, or press `Clear choice` first where the test is about a later state.
  - **`disabled` → `aria-disabled` on the send button.** jest-dom's `toBeDisabled()` and
    `toBeEnabled()` ignore `aria-disabled`, so each one on the send button becomes an attribute
    assertion (`toHaveAttribute('aria-disabled', 'true')`, or its absence), not a rename.
  - **Radios `disabled` while submitting → the group `aria-readonly`.** The radios stay enabled,
    and a click leaves the selection as it was. `Clear choice` becomes `aria-disabled`.
- New: `packages/workspace-views/src/__tests__/DecisionsView.answer.test.tsx`. It uses
  `DecisionsView` with the same stateful fake `useDecisions` as `DecisionsView.ruling.test.tsx`, so
  a test can push a poll's document. Its host is `fakeDecisionsHost`.

#### Deliverables

- [ ] The store states, the deadline, the late-answer guard, Read again and the judging helper.
- [ ] The card's selection, the button's words and states, the not-known line, the note's words and
      keys, and no `<form>`.
- [ ] The migrated selectors and the new tests.

#### Acceptance Criteria

- [ ] A decision or operational item is first shown with its recommended word selected and the
      button `Send "<word>"`. One press sends that word.
- [ ] The page's own selection sets no `data-codev-unsent`, is not held when its item leaves, and
      follows a changed recommendation. After the first press of a word, a Clear choice or a
      keystroke in the note, it is kept and held as drafts are today.
- [ ] Tasks and information keep today's selection.
- [ ] The labels, and the inert states, as in the spec's table.
- [ ] Enter or a click on a word never sends. Ctrl or Cmd with Enter in the note sends.
- [ ] Each row of "Sending, and after". Read again reads and never rules. Only a pressed Read again
      makes a card live. The late-answer rules hold.
- [ ] A host of today's kinds behaves as today, plus the new selection and button.
- [ ] Packages' `check-types` and tests, and porch's checks, pass.

#### Test Plan

In `DecisionsView.answer.test.tsx` (unit), with fake timers where a deadline is involved:

- **Selection.** Selection by kind: a decision, an operational item, a task with one word and one
  with several, information `seen`, and a decision with no option marked recommended.
- **The page's selection is not a draft.**
  - There is no marker, and nothing is held when a poll drops the item.
  - A poll that moves the recommendation moves the selection.
  - Pressing the already-selected word sets the marker, and the selection no longer follows.
  - A keystroke in the note makes a draft that is held when the item leaves.
- **Labels.**
  - The three labels, plus the no-options item.
  - `Choose one` takes the focus. A click on it and Ctrl+Enter in the note call no `rule`.
- **No implicit submission.** There is no `<form>` around the radios. Enter on a radio calls no
  `rule`.
- **Ctrl/Cmd+Enter.** Both send. Plain Enter does not. During a composition nothing is sent.
- **Sending.**
  - The button reads `Sending…`. The radiogroup has `aria-readonly="true"` and the note is
    `readOnly`.
  - The focused radio keeps the focus. A click on another word, its label, or an arrow key on
    the focused radio changes nothing, while sending and while not known. `Clear choice` is
    `aria-disabled` and does nothing.
  - A second press makes no second `rule` call.
- **Each row of the table.**
  - done.
  - refused (`role="alert"`, the selection and note kept, the button live).
  - error.
  - `not-known` from the host, with its message.
  - A throwing `rule()`.
  - A never-settling one, which becomes not known after 30 s.
  - #2244: a question sent first does not count against the 30 s.
  - The dropped word's `Your note is kept.`
- **Late answers.**
  - A document after the deadline gives done.
  - A refusal after it makes the card live with the reason.
  - A `not-known` after it changes nothing.
  - A late answer while Read again is in flight is dropped, and so is one after Read again made the
    card live.
- **Read again.**
  - `read` is called, `rule` is not, and the button is `aria-disabled` while the read is out.
  - Item still open: live, with the selection and note as they were.
  - Ruled with exactly what was sent: done.
  - Ruled otherwise, gone, or duplicated: held at the top.
  - The read fails (`error`, `not-found`): still not known, with the read's message, and Read again
    live again.
- **Polls.** Item still open: still not known. Ruled exactly: done. Ruled otherwise: held.
- **Today's kinds.** A host typed with today's kinds: an `error` is shown, and the button is live.

The changed assertion in `DecisionsView.ruling.test.tsx`: "shows a thrown send on the card and
unlocks it" now expects the not-known line. The spec's table reads a throwing `rule()` as not known.

Pure tests in `decisionsPieces.test.tsx`: `freshDraft` by kind, and `notKnownOutcome` against
`\r\n` versus `\n` rulings, a word alone, a note alone, and both.

### Phase 3: Card layout, keyboard and screen reader, and Ask its architect

**Dependencies**: Phase 2

#### Objective

The issue's layout and accessibility, and the question control as the card's second button.

#### Files to Create / Modify

- `packages/workspace-views/src/components/decisions/DecisionCard.tsx`
  - Each word is a `label.decisions-option.decisions-choice`: the radio, then
    `.decisions-option-word` (bold) with `.decisions-badge` (`Recommended`) beside it on the first
    line, then `.decisions-option-desc` on the line under. These are separate elements, and the
    term's `:` goes.
  - The radio is named by the word and the badge (`aria-labelledby`) and described by its meaning
    (`aria-describedby`). Its name changes from `accept: merge as is Recommended` to
    `accept Recommended`. Selectors that match the whole old name are migrated, for example
    `decisions-tab.test.ts`'s `exact: true` lookup.
  - Only the writable card's choices get the new markup. The read-only `OptionList` (a card that
    takes no word, and `HistoryCard`) keeps today's `OptionText`, reading "word: what it does",
    so `DecisionsView.test.tsx` and `DecisionsView.history.test.tsx` keep their names.
  - The fieldset is `role="radiogroup"`, named by its legend (`aria-labelledby`), with
    `aria-readonly="true"` while read-only.
  - `.decisions-card-body` and `.decisions-form` stay sibling elements.
  - On a writable item that can be asked about, `Ask its architect` sits in
    `.decisions-form-actions`, after the send button. It is `aria-expanded` and `aria-controls`
    the box.
    - A press shows the `AskForm` under the buttons and moves the focus into its box. A press
      while the box is empty hides it again.
    - The box shows by itself whenever its draft has text, its question is in flight, or it carries
      a refusal.
    - An item nobody can be asked about shows today's line under the buttons instead.
    - A Tower that takes no questions shows neither.
    - A card that takes no word but can be asked keeps the box where and as it is today.
  - The open or closed state is the card's own `useState`. Text, flights and refusals are in the
    store, so a closed Machine row never hides typed text.
- `packages/workspace-views/src/components/decisions/AskForm.tsx`: an optional prop that focuses
  the box when it is first shown by a press. The `<form>` and its words are unchanged.
- `packages/workspace-views/src/styles.css`, using the existing `--codev-wv-*` variables only:
  - Words stacked. Each label is a full-width flex target, `min-height: 44px`. The word is bold,
    the description sits on its own line, and the `disabled` dimming is dropped.
  - The `aria-readonly` group is dimmed, as the read-only note is today.
  - `.decisions-form-actions` wraps (`flex-wrap: wrap`, a gap). Its buttons are `min-height: 44px`
    and `flex-shrink: 0`.
  - The second button is styled like `decisions-ask-btn`.
  - `[aria-disabled="true"]` replaces the `:disabled` look on the send button.
  - One column. Nothing is added for two columns, so any host can lay out two of its own.
- Selector migrations for the moved question box (press `Ask its architect` first):
  - `DecisionsView.ask.test.tsx` and `apps/web/__tests__/machine/DecisionsPanel.test.tsx` (unit).
  - e2e, edited now, run in phase 5: `decisions-tab`, `spec-2045-machine-view` and
    `bugfix-2253-keyboard`.

#### Deliverables

- [ ] Markup, ARIA, CSS and the second button.
- [ ] Tests for each.

#### Acceptance Criteria

- [ ] A radio's accessible name is "`<word>` Recommended" (or the word alone), and its
      description is the meaning.
- [ ] The radiogroup is named `Your word`, and is `aria-readonly` only while read-only.
- [ ] Tab order: the words (one stop), `Clear choice` when shown, the note, the send button,
      `Ask its architect`.
- [ ] `Ask its architect`: `aria-expanded`, the focus moves into the box, an empty box hides, a box
      with text, a question in flight or a refusal always shows. The no-word and no-recipient cases
      are as today.
- [ ] The tokens test holds. The 44 px targets and the wrap are measured in a browser in phase 5.
- [ ] The question box, requests, replies, History and held drafts suites pass with only these
      selector changes.

#### Test Plan

- In `decisionsPieces.test.tsx` and `DecisionsView.answer.test.tsx`:
  - `getByRole('radio', { name: 'accept Recommended' })` and `toHaveAccessibleDescription('merge as is')`.
  - `getByRole('radiogroup', { name: 'Your word' })`.
  - DOM order by `compareDocumentPosition` for the tab order.
  - The body and form are not nested in each other.
  - Each case of `Ask its architect`, including a box kept open by a typed question after the card
    remounts.
- `styles-tokens.test.ts` unchanged, and it must pass. jsdom lays nothing out, so the 44 px
  targets, the stacking and the wrap are measured in the browser in phase 5, not asserted on the
  stylesheet's text.

### Phase 4: After a ruling, and the Machine rows

**Dependencies**: Phases 2 and 3

#### Objective

The done announcement and the focus after done, in each list. The Machine list's Esc and `Not sent`.

#### Files to Create / Modify

- `packages/workspace-views/src/components/decisions/afterRuling.ts` (new), pure:
  - `doneLine(sent: { word?: string }, waiting: number)` gives
    `Sent "wait". 2 wait on you.`, `… 1 waits on you.`, `… Nothing else waits on you.`, or
    `Sent your note. …`. The singular `1 waits on you.` is mine, and I will name it to the architect
    at the gate.
  - `nextFocusKey(before: readonly string[], doneKey, takesWord: (key) => boolean): string | null`
    gives the first key after `doneKey` in `before` that still takes a word, else the nearest
    before it, else null.
  - Both are exported from `index.ts` for the Machine list.
- `rulingState.ts`:
  - `RulingState.done: readonly RulingDone[]`, where `RulingDone` is `{ key; id; word?: string }`.
    An entry is appended wherever a ruling becomes done: the rule's document, a late answer, a
    pressed Read again, or a poll's reconcile.
  - `useRulingState` takes a sixth, optional argument
    `{ onRulingDone?(done: readonly RulingDone[]): void }`. It reports every entry not yet reported
    in one call per commit, from an effect guarded by a ref for the highest key reported, and then
    drops them. Nothing done in the same batch is lost.
  - `RulingStore.unsent: ReadonlySet<string>` holds the ids of items whose stored draft has text
    (`draftText`) and which are neither sending nor not known.
  - `RulingDone` is exported as a type.
- **How a page handles done, the same in both lists.**
  - `onRulingDone` only appends the entries to a pending ref.
  - The page's own effect is declared after the store (in the Machine list, a parent effect, which
    React runs after the scopes'). It flushes the pending entries in order:
    1. It writes one line: a `Sent …` sentence for each ruling done in that commit, in the order
       they were reported, then the count once.
    2. It makes one focus decision. Each candidate move is judged against the card of its own
       ruling, and the last candidate that qualifies wins. That is at most one, since only one card
       can have held the focus.
    3. Only then does it replace the "previous order" ref with this commit's order.

    So `nextFocusKey` always reads the order from before the ruling, however the entries arrive.
- `packages/workspace-views/src/components/DecisionsView.tsx`:
  - A `role="status"` paragraph under the header, always rendered and empty until a done. It shows
    the line for the last flush, counted with `waitingCount(doc)` from the document after the
    ruling.
  - The focus moves only if, when the effect runs, `document.activeElement` is the body (or null)
    or inside the done item's card. It goes to `nextFocusKey`'s card (`decisionCardDomId`). If
    there is none, it goes to the done card where it still stands, and failing that to
    `.decisions-content`, given `tabIndex={-1}`.
  - The order is the cards' display order (by kind, then file order), from a ref holding the
    previous commit's order.
  - It never focuses a stuck card or any control.
- `apps/web/src/machine/DecisionsPanel.tsx`:
  - `WorkspaceRulingScope` passes `onRulingDone` to the panel with its path, and reports
    `store.unsent` through `onUnsent(path, ids)` in a layout effect, as `onHolds` does.
  - The panel keeps a `role="status"` paragraph under the header, with the done line counted by
    `listCounts(view).waiting`.
  - Focus: `nextFocusKey` over the display order of the decision rows from the previous commit
    (a ref updated in the panel's own effect, which runs after the scopes'), with `row.item.writable`
    as "takes a word". The next row's card if it is open, else its toggle. With none, the section.
    The same "in the card or nowhere" rule applies.
  - Esc: the portaled card is wrapped in a `div` with `onKeyDown`, as the tracked rows already are.
    A new `WorkspaceRulingScope` prop, `onEscape(rowKey)`, is the panel's closer: it removes the key
    from `expanded` and moves the focus to the row's toggle after the row has closed. Esc skips an
    IME composition and an event already handled.
  - `DecisionRowView` shows `Not sent` in its meta while closed and its item is in that
    workspace's `unsent`.
- `apps/web/src/machine/machine.css`: the status line's spacing, collapsing to nothing while empty
  (still rendered, so the live region exists before the text arrives).

#### Deliverables

- [ ] The helpers, the store's done reports and unsent set.
- [ ] The Decisions view's line and focus. The Machine list's line, focus, Esc and `Not sent`.
- [ ] Tests.

#### Acceptance Criteria

- [ ] One polite announcement, in a region present before it, with the words and count forms
      above, in both lists.
- [ ] The focus moves to the next card that takes a word only if it was in the card or nowhere,
      never to a control or a stuck card's Open.
- [ ] Machine list: Esc closes the row, keeps the draft and puts the focus on the toggle. A closed
      row with the owner's draft says `Not sent`, but not for the page's own selection, and not
      while the card is sending or not known. Closing a row mid-send or while not known loses no
      state.
- [ ] Packages' `check-types` and tests, and porch's checks, pass.

#### Test Plan

- `afterRuling.test.ts`: every `doneLine` form. `nextFocusKey`: next after, nearest before, none,
  and a done key missing from `before`.
- `DecisionsView.answer.test.tsx`:
  - The empty status region is there before any ruling.
  - The done line after a press, with requests waiting counted.
  - The focus goes to the next writable card from the send button, and from nowhere.
  - It stays where it is when the focus is in another card's note.
  - It is never a stuck card's Open.
  - The last card keeps the focus.
  - A done reached through a poll is announced once.
  - Two not-known cards finished by the same poll give one line with both `Sent …` sentences and
    the count once.
- `apps/web/__tests__/machine/DecisionsPanel.test.tsx` (fetch stubbed, as the file does now):
  - The done line counted across two workspaces. The focus goes to the next row's card when that
    row is open, else to its toggle, else to the section.
  - Two workspaces' rulings done in the same commit give one line naming both.
  - Esc closes and keeps the draft, and the focus is on the toggle. Esc during a composition does
    nothing.
  - `Not sent` for a typed note and for a chosen word. Not for the page's own selection, and not
    while sending or not known.
  - A row closed mid-send, then reopened, still reads `Sending…`. An answer that arrives while the
    row is closed is taken: the line is said and the row leaves.
  - A row closed while not known reopens not known.

### Phase 5: Browser tests, pictures, docs

**Dependencies**: Phases 1–4

#### Objective

Show in a real browser, at phone width first, that the spec's four flows work on a real trial
Tower. Take the pictures. Bring the docs in line.

#### Files to Create / Modify

- `packages/codev/src/agent-farm/__tests__/e2e/decisions-tab.test.ts`: a new
  `Issue #2431: answer by choosing` block for 390 × 844 (touch) and then 1440 × 900.
  1. **First shown.** The recommended word is selected and the button reads `Send "accept"`. One
     press writes exactly `accept` under the word line, checked on disk, and the done line says it.
  2. **Another word.** Choose `rework`: the button reads `Send "rework"`, and one press writes
     `rework`.
  3. **A scroll that starts on a word.** A touch scroll gesture (CDP `Input.dispatchTouchEvent`
     from the word's centre upward), and a wheel at 1440. No POST to `api/decisions/rule` is made
     (the page's request log) and the file is unchanged. Selecting the word is allowed.
  4. **No answer, nothing written.** `page.route` aborts the rule POST: the card says
     `It is not known whether this was sent.` with `Read again`. Pressing Read again makes one GET
     of `api/decisions` and no POST, and the card is live again with the selection and note kept.
     One press then writes once.
  5. **No answer, written.** The route fetches and then aborts, so Tower writes and the page gets
     no answer. Read again finishes the card: done, with the line.
  6. **Layout**, measured: every word label and button is 44 px or taller, the labels are stacked,
     and nothing scrolls sideways at 390.
- The pictures, from the same block (`screenshot()`), at 390 and then 1440:
  - first shown;
  - another word chosen;
  - sending (the route held open until after the shot);
  - no answer with Read again;
  - refused (`route.continue` with a stale fingerprint, so the refusal is Tower's real
    `item-changed`).

  They are copied into `codev/reviews/2431-decision-cards-answer-by-choos/` as
  `NN-<state>-<width>.png`, phone width first.
- `packages/codev/src/agent-farm/__tests__/e2e/spec-2045-machine-view.test.ts`:
  - From an open row's card, one press sends the recommended word. The row leaves, the done line
    says it, and the next row takes the focus.
  - Esc closes a row with a typed note, the focus is on its toggle, and the row says `Not sent`.
- Docs, in both trees (`codev/` and `codev-skeleton/`):
  - `resources/commands/agent-farm.md`, the Attention tab paragraph: "a click box per word … and a
    comment box. Submitting writes…" becomes the recommended word selected, the send button that
    names what it sends, the optional note, and the not-known state with Read again.
  - `resources/decision-protocol.md`, "What the tab reads": "a comment box, and above them a box to
    ask its architect" becomes an optional note and `Ask its architect`.
- Runs, each on a suite slot with the load under 30: `playwright.decisions.config.ts` (decisions
  tab, keyboard, requests, track, history), `playwright.machine-manager.config.ts` (spec 2045) and
  `playwright.conversation.config.ts` (spec 2294's `Comment` selector).

#### Deliverables

- [ ] The new browser tests, and the migrated suites passing.
- [ ] Ten pictures in the review folder.
- [ ] The docs, in both trees.

#### Acceptance Criteria

- [ ] The four flows pass at 390 and then at 1440, plus the written-but-unanswered case.
- [ ] The touched suites pass locally on a trial Tower. `dashboard-e2e.yml` is dispatched on the
      gate head, and the run is named in the PR.
- [ ] The pictures are there, phone width first.
- [ ] `grep` over both trees finds no doc still describing `Submit` or a comment box on a card.

#### Test Plan

As above. The isolation is the configs' own: throwaway port, state dir and socket dir, `mkdtemp`
workspaces, and the repo's decisions file checked byte for byte after the suite. The review phase
names the run and the pictures in the PR.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| The page's selection leaks into a draft and holds a reload or a held draft | Medium | Medium | Computed per render and stored nowhere until an edit. Tests on the marker, on holding and on following |
| A late or repeated answer flips a card that has moved on | Low | Medium | A flight number per press. Taken only while that flight is not known and no read is out. Tests for each drop |
| React keeps a controlled radio from reverting on a prevented click | Low | Medium | Unit tests assert the checked radio after a click while read-only. The browser test does too, in phase 5 |
| A focus move on done lands under a person who went elsewhere | Low | Medium | Only from the card or from nowhere, judged when the effect runs. Tests for elsewhere |
| The Machine row's card unmounts mid-send | Medium | High | All state in the store, and timers in the store's refs. Tests for close mid-send and while not known |
| Many suites break on renamed and moved controls | High | Low | Migrated in the phase that renames them. Named in phase 2: the selector renames, the pre-selection's flipped "disabled until chosen" assertions, `toBeDisabled` becoming `aria-disabled` assertions on the send button, the radios' `disabled` becoming the group's `aria-readonly`, and the radio's shorter name. Beyond those mechanical changes, the only behaviour assertions that change are the two hosts' mapping and the thrown `rule()`, which the spec's table makes not known |
| Two rulings done in one batch collapse into one announcement and one focus move | Low | Medium | Reported in one call per commit and flushed by the page in one effect: one line naming each, one focus decision, then the order ref updated. Tests with two in one poll, and across workspaces |
| The 401's plain text becomes not known, though Tower refused it | Low | Low | As the spec says (not JSON means no readable answer). Read again then shows the read's own 401, so nothing is sent twice |
| The scroll-gesture test is flaky across Chromium versions | Medium | Low | The assertion is about requests and bytes (nothing sent), not about where the page ended up |

## Documentation Updates

- `resources/commands/agent-farm.md` and `resources/decision-protocol.md`, in both trees (phase 5).
- `codev/resources/arch.md` (the Work and Attention panels' host-adapter entry): `rule()`'s
  `not-known` and the card's not-known state, routed at review. Nothing goes in the hot tier unless
  the review finds a cross-cutting fact.
- The release notes are the architect's (`docs/releases/UNRELEASED.md` on its own branch), so I do
  not touch them.
- No platform code (process, shell, path, terminal) is touched, so there is no Windows run. The cost
  is one timer per send in flight and one read per Read again the person presses. Polling is
  unchanged.
