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
