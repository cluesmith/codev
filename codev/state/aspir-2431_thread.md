# aspir-2431 thread: decision cards, answer by choosing

## 2026-12-17 specify

Read the shared card (DecisionCard RulingForm, rulingState, host.ts, kinds.ts, DecisionsView) and
every rule() host: Tower's web host (both Tower pages), the Machine list's per-workspace stores, the
VS Code bridge and webview host.

The one real decision, the contract: two new result kinds on rule() only, in a wider
`DecisionRuleResult` (`requested`, `not-known`), defined with the views' other host types. A host
typed with today's union still satisfies it. Nothing in codev-types changes (the wire is unchanged).
Rejected: a field on `error` (an acceptance is not an error; a forgotten check invites a second
send) and reading every `error` as not known (changes existing hosts, turns known failures into a
needless Read again). Sent to the architect before the plan.

Surprises worth knowing:
- Enter on a radio submits today's form (implicit submission): the new card must send only from its
  button or Ctrl/Cmd+Enter.
- Today's `<fieldset disabled>` in flight drops the focus; the issue wants it kept, so read-only, not
  disabled.
- The view's poll gives the same document object while the version is unchanged, so "the next read"
  after `requested` cannot be observed from polls: the card makes its own read at once.
- The Decisions tab keeps a ruled card (showing what was written) until main closes it; the Machine
  list drops the row. "The item leaves" is read as each list's own behaviour, unchanged.

Architect (2026-12-17) agreed the contract and the host change, with one change: `requested` is
finished by any read (done, or held) but made live only by a Read again the person presses; a line
"Sent. Not yet confirmed by the machine." with Read again; a failed read leaves it Requested. Done
line words: 'Sent "wait". 2 wait on you.' / 'Nothing else waits on you.' / 'Sent your note.'. Spec
amended before the review results came in.

Architect (2026-12-17, minutes later): DROP `requested` entirely; the other host answers with the
machine's own document in one request. DecisionRuleResult = DecisionRulingResult | not-known. The
30 s deadline stays as a backstop (that host gives its own words after 8 s). Spec amended again.

## 2026-12-17 plan

Plan written (codev/plans/2431-decision-cards-answer-by-choos.md), five phases, one commit each:
contract (DecisionRuleResult; the web host maps postDecisionRuling's `error` to `not-known`, read and
ask untouched; the VS Code bridge: unreachable/unreadable are not-known except `Tower not running`),
answer (store + card: recommended selected, Send "word" / Send note / Choose one, one send per
press with a flight number, the 30 s deadline started just before host.rule, the late-answer guard,
Read again judged by one pure helper shared with reconcile), layout (word markup, radiogroup,
accessible name/description, 44 px, Ask its architect), lists (done line + focus in both lists,
Machine rows' Esc and Not sent), browser (390 then 1440, pictures, docs in both trees).

Worth knowing:
- Porch's implement checks run only in packages/codev; workspace-views, apps/web and apps/vscode
  check-types and tests run by hand per phase (CI runs them all).
- A thrown rule() now reads as not known (the spec's table), so one existing store test changes
  meaning besides the two hosts' mapping.
- Machine list cards are portaled: React events bubble to the workspace scope, not the row, so Esc
  is caught on a wrapper inside the portal (as tracked rows already do with onFocus).

## 2026-12-17 implement: contract (phase 1)

Committed f534d1b14. `DecisionRuleResult` in host.ts (exported from `.` and `./host`); the web host maps
postDecisionRuling's `error` to `not-known` (read and ask keep `error`); the VS Code bridge answers
`not-known` for unreachable/unreadable except `Tower not running`; the store shows a `not-known` as an
`error` until phase 2. Suites green: workspace-views 579, vscode unit 2240, web 2643, porch's codev
build+test.

Surprise: the worktree had no node_modules. Installed with `pnpm install --frozen-lockfile --offline`
(nothing downloaded), then built types, sdk, core and artifact-canvas, as CI does, so the apps'
check-types can resolve them.

## 2026-12-17 implement: answer (phase 2)

The store (`rulingState.ts`): `freshDraft` chooses a decision's or operational item's recommended
word (tasks and information keep the only-word rule), still computed per render and stored nowhere.
New `notKnown` map beside `submitting`; one send per press (a sync `pressing` set plus the state); a
30 s deadline (`RULING_ANSWER_MS`) started just before `host.rule`, after any questions (#2244); a
throw is now `not-known` with the error's own message; late answers taken only for the same press
with no read out; `onReadAgain` reads through `host.read` and judges with `afterReadAgain`;
`notKnownOutcome` (built on `draftTarget`) is shared by reconcile and Read again. Only a pressed
Read again makes a card live; a poll can only finish it.

The card: the ruling form is a `div.decisions-form` (no `<form>`, so no implicit submit), the radios'
fieldset is `role="radiogroup"` with `aria-readonly` while sending or not known (never `disabled`),
clicks and arrows are cancelled while read-only, Clear choice and the send button are `aria-disabled`
rather than disabled. Button: `Send "word"` / `Send note` / `Choose one` / `Sending…` / `Read again`
(one element). Note: `Optional note`, `Add a note, if you like`, Ctrl/Cmd+Enter sends (not during IME).

Meaning that changed in existing tests (besides renames): a keystroke in the note now makes a draft
that carries the page's recommended word, so held drafts read `approve\n\n<note>`; tests about a
note alone press Clear choice first. The e2e files are migrated now and run in phase 5.

Checked the new tests can fail: broke each guard (arrow, click cancel, late-read guard, Read again
live, onEdit guard, one-press guard, same-tick guard, CRLF compare, IME, deadline-after-questions,
timer cleanup) and each was caught. One of those runs took two test files in one vitest call, against
the one-file rule; every other run was one file.

## 2026-12-17 implement: layout (phase 3)

A writable card's word is now its own parts beside the radio: `.decisions-option-word` (bold, the
body font, no code background), `.decisions-badge` and `.decisions-option-desc`, laid out by a grid
in the label (radio, word and tag on the first line, the meaning under the word), each label full
width and at least 44 px tall. The radio is named by the word and the tag (`accept Recommended`) and
described by the meaning. The read-only option list (no word to give, History) keeps "word: what it
does". The radiogroup is named by its legend; the `aria-readonly` group is dimmed as the note is.
The card's buttons wrap, at least 44 px, never shrink; the send button's inert look follows
`aria-disabled`.

`Ask its architect`: a second button after the send button on a card that takes a word and can be
asked about. Its open state is the card's own; the box shows by itself while it holds text, a
question in flight or a refusal (all in the store, so a closed Machine row hides nothing typed). A
press shows the box under the buttons and focuses it; a press on an empty box hides it. Once the
owner has been in a box that showed itself, it stays open, so it never vanishes from under the focus
when its question goes (found while writing the tests). Where nobody can be asked, today's line sits
under the buttons; a card that takes no word keeps today's box where it was.

Kept as it was: the refusal and not-known lines stay between the note and the buttons ("under the
words", next to the button they are about), as the spec's table says "as today".

Tests: new cases in decisionsPieces for the names, the parts, body and form apart, the read-only
group, the tab order and each Ask its architect case (a closing row modelled with the store kept and
the card unmounted). Selector migrations: the Ask box is opened first in the ask, answer and pieces
suites, the web Machine panel, the VS Code webview, and the three e2e files (type-checked, run in
phase 5). Broke each new guard once (focus, each of the three "shows by itself" reasons, the sticky
open, the hide, the badge in the name, the box's place) and each was caught.

## 2026-12-17 implement: lists (phase 4)

After a ruling is done, each list says one polite line and moves the focus. The store records a done
ruling (`RulingState.done`: key, id, word) wherever one becomes done: the rule's document, a late
answer, a pressed Read again, a poll's reconcile. A sixth, optional argument to `useRulingState`
(`{ onRulingDone }`) tells the page, once per commit, from an effect, then drops what it told. A
ref of the highest key told guards against telling one twice; the drop already covers every flow a
test can drive (that one mutation survives), so the ref is for a render that skips the drop update
(a more urgent update rendered first), where the same entries would be seen again.

The line: `Sent "wait".` or `Sent your note.` for each ruling in that commit, then the count once:
`2 wait on you.`, `1 waits on you.`, `Nothing else waits on you.` It is in a `role="status"`
paragraph under the heading, always rendered (empty takes no room), outside every card. Each line is
a new child node, so the same words said twice are announced twice. `doneLine` takes a list of what
was sent rather than one (the plan's signature), since one commit can finish several.

The focus moves only when it was in the done card, nowhere (the body), or on the list itself (a press
on no control focuses it). The order is the one from before the ruling (a ref of the previous
commit's). Decisions view: the next card that takes a word in the order shown (by kind, then file
order), else the nearest before, else the done card where it still stands, else the list
(`.decisions-content`, now `tabIndex=-1`, not scrolled to). Machine list: the next decision row's card
if open, else its toggle, else the section (not scrolled to). Never a control in a card, never a
stuck card.

Machine rows: Esc in a decision row's card (a wrapper div around the portaled card) closes the row
and, once closed, puts the focus on its toggle; not during an IME composition, not for an event
already handled. Only decision rows: request rows keep what they did. A closed row says `Not sent`
while its workspace's store holds the owner's draft with text for it and it is neither sending nor
not known (`RulingStore.unsent`, a set keyed by its ids so a keystroke does not change it, reported
in a layout effect as `onHolds` is).

Status-role queries in existing tests now pick their line apart from the done line (the views' file
notices, the Machine panel's read-problem and questions-went lines, the VS Code no-file line). Broke
each new guard once and each was caught but the one named above.

## 2026-12-17 implement: browser (phase 5)

All runs on trial Towers: throwaway ports, scratch state and socket folders, `mkdtemp` workspaces, the
configs' own isolation. Nothing touched the live Tower or the repo's decisions file.

New browser tests. In `decisions-tab.test.ts`, `Issue #2431: answer by choosing`, at 390 (touch) and then
1440, each against a stub architect:
- first shown: the recommended word chosen, `Send "accept"`, no `data-codev-unsent`; one press writes exactly
  `accept`, the done line says `Sent "accept". 2 wait on you.`, the next card takes the focus, one rule request;
- another word: a press chooses `rework`, sends nothing (a poll later, no request, the file as it was) and sets
  the marker; one press writes `rework`;
- a touch scroll (CDP touch events from the word upward) or a wheel over a word, and Enter on a word, send
  nothing. Listeners on the word record that the gesture started there, so the test is not vacuous;
- no answer, nothing written (the rule request aborted): not known with Read again, a poll leaves it so, Read
  again reads and the card is live with `rework` and its note; one press then writes once (two requests in all);
- no answer, written (the route lets Tower write, then aborts): the polls are served the file as it was until
  Read again is pressed, so it is Read again that finds the word: done, with the line, one request;
- sending (the route held): `Sending…`, read-only words and note, a press on another word and on the button
  change nothing; refused (a stale fingerprint, Tower's own `item-changed`); layout: words stacked, full width,
  44 px words and buttons, nothing sideways at 390.
In `spec-2045-machine-view.test.ts`: one press from an open row (the row leaves, `Sent "approve". 1 waits on
you.`, the next row's toggle takes the focus), and Esc (the page's own choice says nothing when closed; a
typed note closes to `Not sent`, the focus on the toggle, the note kept). A lone row starts open
(`initialDecisionExpansion`), so the Esc test lists two items.

Found by the browser runs:
- **A regression from phase 2, fixed here** (`apps/web/src/lib/visibleArea.ts`): with a phone's keyboard up,
  the page keeps the box being typed in and its send control in sight, and found that control as the box's
  `<form>`'s submit. The ruling form is no `<form>` since phase 2, so the note's send button went under the
  keyboard (the keyboard suite, `bugfix-2253`, caught it; it had not run since). `submitOf` now finds the
  views' send button for a field in the ruling form outside any `<form>`; the question box keeps its own
  form and Ask. Unit tests on the real card through the dashboard host (fails without the fix) and on a
  plain form.
- **The first sending pictures were wrong, though the test passed.** Playwright waits for an `aria-disabled`
  button to be enabled before it clicks it, so the press on `Sending…` waited out the card's 30-second
  deadline: the card went to not known, Playwright pressed Read again, and the card was live again before
  the picture. The press is forced now (as a person's is) and the test checks the card still reads
  `Sending…` after the picture. That detour did show the deadline, Read again and live-again path working in
  a real browser.
- A wheel sent with the pointer on a word reaches the page after the page has scrolled, so its event lands on
  whatever word is under the pointer by then (seen: ops-3's `split`). The wheel test checks the pointer is on
  main-12's `hold` as the wheel is sent, then that a wheel reached the page; the touch test checks its
  `touchmove` reached main-12's `hold` (touch events stay with the element they started on). Both listen at
  window level.

Docs, both trees: `resources/commands/agent-farm.md` (the Attention tab paragraph, Questions, the refusal and
the notice to main) and `resources/decision-protocol.md` (what the tab reads, "takes a word" for "takes a
submit"). Beyond the plan: `docs/workspace-views.md`, which hosts outside this repo read for the contract, gets
a Ruling paragraph (`rule()`'s `not-known`, the sixth argument and the helpers for a page that shows cards
outside the view). The VS Code cockpit harness picked "the first send button not `disabled`" for a contrast
check; the inert button is `aria-disabled`, so it now skips that too (the harness drives VS Code; not run).

Runs on the phase's head, each config whole: decisions 101 passed, 1 skipped (the keyboard suite included);
Machine Manager 103 passed, 5 skipped. The conversation config (spec-2294, 14 passed) ran before the
`visibleArea` fix, which changes nothing for a field in a `<form>` or outside the views' ruling form, so
nothing it tests. apps/web unit suite: 2657 passed, 1 skipped.

Pictures, card by card, phone width first: `codev/reviews/2431-decision-cards-answer-by-choos/01…05-*-390.png`,
`06…10-*-1440.png` (first shown, another word, sending, no answer, refused).

## 2026-12-17 review

Review written (`codev/reviews/2431-decision-cards-answer-by-choos.md`): every success criterion met,
with the phase that delivered it; the deviations are the ones named above (the `visibleArea` fix, the
docs Ruling paragraph, the cockpit harness changed but not run). Routed to the cold docs only: a ruling-card
bullet in arch.md's Attention View, and three lessons (Playwright's wait on an `aria-disabled` press, a
wheel's target after the scroll, a changed element's old readers). check-types clean in workspace-views,
apps/web and apps/vscode on the review head.

## 2026-12-17 review: PR round 1

PR #2434. Codex REQUEST_CHANGES, Claude APPROVE. Codex read "takes a word" as "offers words" and asked
that the focus skip, and the question box not sit behind its button on, a writable item with no words.
Rebutted: decision-protocol.md defines a card that takes a word as one with nothing under its word line
(`writable`), and such a card has a send button (`Send note`) for Ask its architect to sit beside.

Claude's three minor points, fixed: a late answer to one press is no longer taken while a later press is
out (the fallback is tied to the item's latest press; new test, fails without it); Clear choice now
follows the radiogroup rather than sitting in it (a wrapper keeps the spacing); spaces between a word's
parts so copied text reads. Ran the issue's browser tests again on a trial Tower (16 passed) and compared
the ten pictures with the committed ones: pixel-identical, so the pictures stand.

## 2026-12-17 review: the red Tests run after round 1

The PR's Tests run on the round-1 head failed in workspace-views: `DecisionsView.ruling.test.tsx` still
expected a word's label to read `raisedRecommendedraise the limit now`, the run-together text Claude
flagged. I had run only the two files I changed, not the suite. The test now expects
`raised Recommended raise the limit now`, which is what copied text should read. The accessible name
(`raised Recommended`) and description, asserted in the same test, are unchanged. Whole suites in the
architect's slot: workspace-views 705 passed; apps/web 2657 passed, 1 skipped; apps/vscode unit 2240
passed, 1 skipped. No dashboard re-run: the fix is a test only.

The cockpit harness was not run (it needs an isolated VS Code server). The PR body says what would show the
edit broken.

## 2026-12-17 review: main taken once for the gate

The PR's checks were all green on 7c4f02aa3. On the architect's word I took main once (fa3f433ba: PRs 2433 and
2429). One conflict, `packages/workspace-views/src/styles.css`, resolved keeping both sides: 2403's rule
drawing a stuck card's Open link as a button, then this PR's inert send button rule (`:disabled` and
`[aria-disabled="true"]`). This PR's 44 px rule reaches only buttons in a ruling form, not that link. The
SDK change from main keeps `Tower not running`, which the VS Code bridge's refused-connection case reads.
check-types clean in workspace-views, apps/web, apps/vscode. Whole suites under the suite lock:
workspace-views 707 passed; apps/web 2671 passed, 1 skipped.

## 2026-12-18 verify: the approved head running

The owner approved PR #2434 on 23eecef93 (relayed by the architect); `porch approve` recorded it. Since then
the head has changed only porch's status.yaml.

What I ran: a build of that head (`pnpm build` in packages/codev, which builds the dashboard and the views
into it), then a throwaway Tower from that build (scratch state and socket folders, a throwaway port, mkdtemp
workspaces; never the live Tower or the repo's decisions file) driven by Playwright through the issue's
browser tests, `decisions-tab.test.ts --grep "Issue #2431"`, at 390 px (touch) then 1440 px.

What I saw: 16 passed. One press sent the recommended word and the done line said so. Another word was only
chosen until send was pressed. A touch scroll, a wheel or Enter on a word sent nothing. With no answer, the
card said it is not known with Read again, which read and sent nothing, and the card came back live with its
word and note. Sending, refused and the 44 px layout also passed. I looked at two of this run's pictures.
First shown at 390: `accept` chosen with its Recommended tag, the button `Send "accept"`, `Ask its architect`
beside it. No answer at 390: the alert line with the host's message under it, `rework` and the note kept, and
`Read again` in the send button's place. The Tower stopped with the run; nothing was left listening.
