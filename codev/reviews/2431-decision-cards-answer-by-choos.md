# Review: Decision cards: answer by choosing

## Summary

The shared decision card (`packages/workspace-views`) now has the owner answer by choosing. The
recommended word starts chosen, and one button names what it sends (`Send "wait"`, `Send note`,
an inert `Choose one`). One press sends one ruling. A request with no readable answer leaves the
card in a known state: "It is not known whether this was sent." with Read again, which reads and
never rules. `rule()` gained one result kind, `not-known`; Tower's web host and the VS Code bridge
answer it where they have the case. Five plan phases (contract, answer, layout, lists, browser),
one commit each, all in this PR. Every host gets the new card with no change of its own beyond the
contract. The Machine list also gets the rows' Esc and `Not sent`, which the issue names for it.

## Spec Compliance

- [x] A decision (and operational item) is first shown with its recommended word selected and the
      button `Send "<word>"`; one press sends that word (Phase 2; browser, Phase 5)
- [x] The page's own selection sets no `data-codev-unsent`, is never held, follows a changed
      recommendation; once the owner chooses or types it is kept as today (Phase 2)
- [x] Tasks and information keep today's selection rule (Phase 2)
- [x] The three button labels; `Choose one` is `aria-disabled`, focusable, inert (Phase 2)
- [x] Enter, a click or a touch on a word never sends; Ctrl/Cmd+Enter in the note sends (Phase 2;
      the touch scroll, wheel and Enter in a real browser, Phase 5)
- [x] Each row of the "Sending, and after" table, including not-known from a stand-in host, a
      throwing `rule()` and one that never returns (fake timers) (Phase 2; done line, Phase 4)
- [x] Read again calls `read()` only; an item still open after a pressed Read again is live again
      with its selection and note (Phase 2; browser, Phase 5)
- [x] No read the person did not press makes a not-known card live; a poll may only finish it
      (Phase 2; browser, Phase 5)
- [x] A host returning only `document | refused | error` compiles unchanged and behaves as today
      plus the new selection and button (`DecisionsView.answer.test.tsx`, "a host that answers only
      today's kinds"; `decisions-api.test.ts`) (Phases 1–2)
- [x] Tower's web host answers `not-known` for a rule with no readable answer; the VS Code bridge for
      unreachable (not refused) and unreadable (Phase 1)
- [x] Done: one polite announcement in a region present before it, with each count form; the focus
      moves only from the card or nowhere, never to a control or a stuck card's Open; in the
      Decisions view and the Machine list (Phase 4; browser, Phase 5)
- [x] Machine list: Esc closes a row keeping the draft and the focus on the toggle; `Not sent` on a
      closed row with the owner's draft; a row closed mid-send or while not known loses nothing
      (Phase 4; browser, Phase 5)
- [x] Words stacked, 44 px targets and buttons, only existing `--codev-wv-*` variables (the tokens
      test holds) (Phase 3; measured in the browser, Phase 5)
- [x] The question box, requests, replies, History and held drafts behave as today; their suites
      pass with selector changes only. The behaviour assertions that changed are the hosts' rule
      mapping and a thrown `rule()` now reading as not known (Phases 1–3)
- [x] Browser tests at 390 px then 1440 px for the four flows (Phase 5)
- [x] Pictures at 390 px first, then 1440 px, in `codev/reviews/2431-decision-cards-answer-by-choos/`:
      first shown, another word chosen, sending, no answer with Read again, refused (Phase 5)

## Deviations from Plan

- **Phase 2:** none in substance. One consequence worth naming: a keystroke in the note makes a
  draft that carries the page's recommended word, so a held draft reads `approve` then the note.
  Tests about a note alone press Clear choice first.
- **Phase 3:** a question box that showed itself and that the owner has been in stays open. Without
  that, the box closed under the focus when its question went. Found while writing the tests. The
  refusal and not-known lines stay between the note and the buttons, as today's error line does.
- **Phase 4:** `doneLine` takes a list of what was sent, not one item, because one commit can finish
  several rulings (one poll ending two not-known cards).
- **Phase 5:**
  - `apps/web/src/lib/visibleArea.ts`: `submitOf` is exported and also finds the views' send
    button for a field in `.decisions-form` outside any `<form>`. Phase 2 made the ruling form a
    `div`, and the keyboard suite (`bugfix-2253`) found the note's send button under a phone's
    keyboard. That was a regression from Phase 2, fixed here, with unit tests on the real card
    through the dashboard host and on a plain form.
  - `docs/workspace-views.md` gets a Ruling paragraph (not in the plan): `rule()`'s `not-known`,
    the sixth argument, and the helpers for a page that shows cards outside the view. Hosts outside
    this repository read that file for the contract.
  - `apps/vscode/scripts/cockpit-harness/cockpit-verify.mjs` and its README: the contrast check
    looked for "the first send button not `disabled`" and now skips an `aria-disabled` one too.
    The harness drives VS Code and was **not run**.
  - `decision-protocol-doc.test.ts` quotes the reworded refusal sentence from the protocol doc.

## Consultation Feedback

Consultation in this workspace runs two lanes, Codex and Claude (`.codev/config.json`
`porch.consultation.models`). Gemini is not configured. ASPIR runs no per-phase implementation review.

### Specify Phase (Round 1)

Both lanes read a later revision than the one they were handed: the architect dropped the
`requested` state while the round was running, and the spec was amended at once. Each output carries
the "repository moved" warning for that reason. Both reviewed the on-disk revision.

#### Codex (COMMENT)
- **Concern**: `Not sent` condition ambiguous → **Addressed**: a closed row says it only when its
  card is neither sending nor not known (`requested` is gone).
- **Concern**: does a press on the already-chosen recommended radio make a draft (no `change` fires)?
  → **Addressed**: yes, the first press of any word does; the card catches it with `onClick`. Tested.
- **Concern**: the done announcement's construction and count scope → **Addressed**: two sentences;
  `Sent "wait".` or `Sent your note.`, then `2 wait on you.` / `1 waits on you.` /
  `Nothing else waits on you.`; the count is the list's own waiting count, requests included.
- **Concern**: Read again's "refusal" is not a `DecisionsFetchResult` kind → **Addressed**: a failed
  read is the read's own `not-found` or `error`.
- **Concern**: read-only radios need an exposed state → **Addressed**: the fieldset is a `radiogroup`
  with `aria-readonly="true"`; clicks and arrows are cancelled.
- **Concern**: tests for the accessibility details → **Addressed**: listed in Test Scenarios and written
  in Phases 2–4.
- No security concern → **N/A**.

#### Claude (COMMENT)
- **Concern**: a closed Machine row unmounts its card, so sending, not-known and the deadline must
  live in the store → **Addressed**: they sit beside `submitting` in `RulingState`; tests close a row
  mid-send and while not known.
- **Concern**: the done line, count and focus belong to the pages → **Addressed**: the store tells the
  page (`onRulingDone`); each list owns its line and focus.
- **Concern**: a writable item with no words would show `Choose one` → **Addressed**: `Send note`,
  `aria-disabled` until the note holds text.
- **Concern**: Assumption 1 is false for Tower's web host (bare `fetch`, no timeout) →
  **Addressed**: corrected. The 30 s deadline and late answers are an ordinary case there.
- **Concern**: a late `refused` or `error` is unstated → **Addressed**: either one makes the card live
  again with the reason, since it proves nothing was written.
- **Concern**: the Ask trigger in the ruling form risks nested forms → **Addressed**: the ruling form is
  no longer a `<form>`.
- **Concern**: "suites pass unchanged" is wrong; the bridge's `unreachable` test inverts →
  **Addressed**: the Success Criteria name the hosts' mapping as the assertions that change meaning.

### Plan Phase (Round 1)

Answered in `codev/projects/2431-decision-cards-answer-by-choos/2431-plan-iter1-rebuttals.md`.

#### Codex (REQUEST_CHANGES)
- **Concern**: done entries batched in one effect can collapse → **Addressed**: one call per commit
  with every entry not yet told; the page writes one line and makes one focus decision. Tested with
  two cards finished by one poll, and across two workspaces in one commit.
- **Concern**: no test that arrows do nothing while read-only → **Addressed**: tested.
- **Concern**: a static 44 px / wrap CSS test is redundant → **Addressed**: cut; the browser
  measurement is the check.

#### Claude (COMMENT)
- **Concern**: Clear choice while read-only → **Addressed**: `aria-disabled` and inert, left in place.
- **Concern**: migration churn understated → **Addressed**: Phase 2 names each kind of change.
- **Concern**: the radio's accessible name, and `OptionText` being shared → **Addressed**: only the
  writable card gets the new markup; the read-only list and History keep their names.
- **Concern**: `querySelector('form')` in tests would match the Ask form → **Addressed**: migrated to
  `.decisions-form`.
- **Concern**: the held branch must clear `notKnown` → **Addressed**.
- **Concern**: the focus target must be computed against the previous order → **Addressed**: computed
  before the order ref is replaced, in the same effect.
- **Concern**: name the Machine scope's Esc callback → **Addressed**: `onEscape(rowKey)`.
- **Concern**: `notKnownOutcome` re-derives reasons → **Addressed**: built on `draftTarget`.
- **Concern**: static CSS assertion → **Addressed**: cut.
- **Concern**: naming `1 waits on you.` at the gate is extra ceremony → **Rebutted**: the singular is
  my wording, not the architect's, so it is named at the `pr` gate. That costs one line.

### PR (Round 1)

Answered in `codev/projects/2431-decision-cards-answer-by-choos/2431-review-iter1-rebuttals.md`.

#### Codex (REQUEST_CHANGES)
- **Concern**: after a ruling, the focus should skip a writable item with no words, since it does not
  "take a word" → **Rebutted**: the project defines the term in `resources/decision-protocol.md`. A
  card takes a word while nothing follows its `**Your word:**` line, which is `writable`, whatever words
  it offers. Such an item waits on the owner, is counted as waiting, and has a send button (`Send note`).
- **Concern**: `Ask its architect` should not hide the question box on a wordless note-only card →
  **Rebutted**: the issue puts that button "beside the send button", and that card has one. The spec's
  exception is for a card with no ruling form.
- **Concern**: CI queued and vitest could not run in the review sandbox → **N/A**.

#### Claude (APPROVE)
- **Concern**: a late answer to one press could be taken while a later press is in flight →
  **Addressed**: the fallback is tied to the item's latest press, with a new test that fails without
  the guard.
- **Concern**: `Clear choice` inside the `radiogroup` → **Addressed**: it now follows the group, in one
  wrapper that keeps the old spacing. The browser pictures, retaken, are pixel-identical.
- **Concern**: the word, tag and meaning run together as copied text → **Addressed**: spaces between
  the parts. They are not drawn in the grid, and the radio's name and description are unchanged.

## Lessons Learned

### What Went Well

- Deciding the host contract with the architect before the plan: one kind on `rule()`, existing hosts
  unchanged by construction. The `requested` state was dropped before any code depended on it.
- Keeping every new card state in the store beside `submitting`. The Machine list unmounts a closed
  row's card, and nothing was lost across a close mid-send or while not known.
- Each new guard was broken once on purpose to see its test fail (arrow, click cancel, late-read
  guard, one-press guard, deadline after questions, IME, and more). Only one mutation survived, the
  done list's double-tell ref, and the thread explains why the drop already covers it.
- The browser runs found what the unit suites could not: the keyboard regression, and pictures that
  were wrong while their test passed.

### Challenges Encountered

- **Phase 2 broke a reader of the form two phases away.** `visibleArea.ts` found the note's send
  control through `closest('form')`. Found by the `bugfix-2253` keyboard suite in Phase 5 and fixed
  there.
- **Playwright's actionability wait on an `aria-disabled` button** turned a press meant to do nothing
  into a 30 s wait. The card went not known, Read again was pressed, and the sending picture showed
  a live card. Fixed by forcing the press and asserting the state after the picture.
- **Wheel events land wherever the pointer is after the scroll.** The scroll test first proved nothing.
  It now listens at window level and checks that the gesture reached the word it is about.
- **The Machine list's cards are portaled,** so their React events bubble to the workspace scope, not
  the row. Esc is caught on a wrapper inside the portal.

### What Would Be Done Differently

- When a phase changes an element's type (`<form>` to `div`), grep for readers of the old structure
  and run the browser suites that read it in that phase, not at the end.
- Wait for both review lanes to finish before committing a spec amendment, so each review covers one
  revision.

### Methodology Improvements

- Porch's implement checks run only in `packages/codev` here. The three packages this work changed
  (`workspace-views`, `apps/web`, `apps/vscode`) were type-checked and tested by hand at each phase.
  A per-package check list keyed by the paths a phase touches would make this automatic.

## Architecture Updates

- Routed: cold — `codev/resources/arch.md`, Attention View — a new bullet for the ruling card. It
  covers the page's own choice (no draft), the form not being a `<form>` (and `submitOf`), `rule()`'s
  `DecisionRuleResult` with `not-known` and which hosts answer it, the 30 s deadline, Read again and
  "only a pressed Read again makes it live", the state in the store, and `onRulingDone`.
- No hot-tier change: this concerns the decisions views only, not every builder.

## Lessons Learned Updates

- Routed: cold — Testing — [From 2431] Playwright waits for an `aria-disabled` control to become
  enabled before clicking, so an inert press can wait out the page's timers; force it and assert the
  state after.
  - Applies when: a test presses a control meant to be inert through `aria-disabled`; does not apply
    to a `disabled` control, or one the test expects to act.
  - Came from: something that went wrong (pictures wrong, test green).
- Routed: cold — Testing — [From 2431] A wheel event's target is whatever is under the pointer after
  the scroll; touch events stay with their starting element. Check that the gesture reached the
  element the test is about.
  - Applies when: testing what a scroll over a control must not do; does not apply to scrolls with
    no target behaviour.
  - Came from: something that went wrong, caught while writing the test.
- Routed: cold — UI/UX — [From 2431] Changing an element's type breaks every reader of the old
  structure (`closest('form')`); grep the readers and run their suites in the same phase. A click on
  an already-checked native radio fires no `change`.
  - Applies when: replacing or retyping an element other code navigates by; does not apply to purely
    visual changes.
  - Came from: something that went wrong (a keyboard regression found two phases later).
- No hot-tier change: none of these is cross-cutting for every builder.

## Flaky Tests

No flaky tests encountered. Every failure in this project was traced to a cause and fixed.

## Follow-up Items

- The VS Code cockpit harness (`apps/vscode/scripts/cockpit-harness/`) was changed to skip an
  `aria-disabled` send button but not run, since it needs an isolated VS Code server. Its `decisions`
  script would show the edit broken by failing with `<theme>: Submit's text contrast is null` (no live
  send button found) or with a figure under 4.5. Worth one run on a machine that runs it.
- Whether a host wants the 30 s deadline configurable (spec, nice-to-know). Not offered.
- Keys for a stuck agent's session: its own issue, as the issue says.
