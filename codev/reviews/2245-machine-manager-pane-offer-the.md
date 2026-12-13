# Review: Machine Manager pane: offer the conversation view (and its typing box) as agent tabs do

## Summary

The Machine Manager's pane on Tower's landing page now renders its terminal through `AgentPane`, so a
Machine Manager on Claude Code gets the same Conversation control, view, box and Stop as an agent tab.
Behind it, in machine scope, the Machine Manager reports its lifecycle under a new `machine-manager`
identity into a separate in-memory store. Two root routes serve its conversation, and the line channel
takes its lines only on a connection that came by the root route. The landing page no longer shows the
setting's broadcast as a raw-JSON toast. The work shipped in four plan phases, one commit each, plus a
merge of `main`.

## Spec Compliance

- [x] SC1: Control at the top right of the Machine Manager's terminal; a click shows its conversation from its record, a second click its terminal (Phase 3; end to end at desktop and phone widths in Phase 4).
- [x] SC2: A line typed in the box reaches the stand-in; Tower answers `written` (Phase 2 line channel; Phase 4 end to end).
- [x] SC3: During a turn the state line says working and Stop is enabled. Stop writes Esc, and the machine-scope interrupt watch ends the turn (Phases 1–2; Phase 4 end to end, exactly one partial reply).
- [x] SC4: With the setting off the control is shown; a click turns it on and shows the conversation; turning it off from a workspace page turns the pane back (Phase 3; Phase 4 end to end).
- [x] SC5: Another harness gets no control, `NOT_CLAUDE_CODE` / `not-claude-code` from the root routes, and `rejected` lines. Shown at unit level as the spec's scenario 14 allows: a second real harness on the scratch Tower would need its own sign-in stub (Phases 2–3).
- [x] SC6: Isolation both ways, over HTTP and the line channel, with nothing written (Phase 2 units; Phase 4 through the real Tower with sockets of the test's own).
- [x] SC7: The machine-scope store is invisible to workspace readers: no workspace `AGENT_STATE_CHANGED`, no `overview-changed`, nothing in the served state behind `/api/overview`, `/api/machine/agents` or a workspace's `/api/state`, never in the liveness sweep. One unit test per reader (Phase 1).
- [x] SC8: Every launch carries the reporter for Claude Code (fresh, resume, crash-loop fallback, fresh rerun, crash relaunch, reconnect restart options), and none for codex or a `buildDirectoryRoleFiles` harness. The reporter names `{ kind: 'machine-manager' }` only (Phase 1).
- [x] SC9: A Machine Manager with no reports gets the control, view and box. Its first `state` carries `activity: null` ("State not known yet", Stop disabled). Shown at unit level (Phases 1–2, the plan's SC9 note).
- [x] SC10: Terminal by default, remembered per device under tab key `machine-manager`. Header, status and Start unchanged; `allowImagePaste` stays false; no new setting; nothing else added (Phase 3).
- [x] SC11: No toast or notification on the landing page when the setting changes, and the control follows without a reload. Page test plus before/after screenshots (Phase 3 unit; Phase 4 end to end and by hand).
- [x] SC12: The machine lookup finds only the live Machine Manager's terminal, so a machine shell gets no control, 404 from the root routes and `rejected` lines (Phase 2 units). The shell itself (Spec 2225, PR #2232) has since landed and is merged here. On a scratch Tower at both widths, a shell's tab shows its terminal with no control, and the Machine Manager's tab keeps its control and conversation beside it (`with a machine shell (Spec 2225)` in the suite; screenshots `with-shell-*.png`).
- [x] SC13: Screenshots at phone and desktop widths, terminal and conversation, in `codev/reviews/2245-machine-manager-pane-offer-the/` and linked from the PR. The machine's own load, memory and disk figures are blanked in the desktop shots.
- [x] SC14: Spec 2136/2141 unit and page suites, Spec 2041's pane and landing-page suites and the stylesheet class check pass. Every test changed in meaning is named in the PR (all phases).
- [x] SC15: The pane reads the setting once at mount. A failed read shows the unreadable control with "try again". It reads again when the landing page's stream comes back after a gap (Phase 3).
- [x] SC16: A report from a previous run never sets the next run's state. A `/clear` within the run is followed (Phase 1 units).

## Deviations from Plan

- **Phase 1**: none in substance. The plan said the empty-holder test would expect `activity: null` from `serveAgentState`. The function serves `null` for an agent with no report, so the test expects the empty store and a null served state. The `activity: null` check moved to Phase 2's stream test, where it belongs.
- **Phase 2**: as the plan's revision said, `line-channel.ts` is unchanged: no scoped refusal wording, just `rejected`. Also, `stopConversationView` drops the machine lookup too, so a remembered harness cannot leak from one test into the next. The scope matrix caught this on a codex case.
- **Phase 3**: the pane API makes the bundle's one `ConversationSettingStore` and hands it to the pane as a prop, instead of the module singleton the plan named. It is still one store per bundle, and each test gets a fresh one. The Machine view's nudge on the setting event is kept, so the only change on that event is that the toast and notification go away.
- **Phase 4**:
  - The suite has its own teardown module, as each own-config suite does.
  - `lineAndKey` moved from `spec-2141-input.test.ts` into `conversation-suite.ts`, shared by both suites. Its body is unchanged; its `site` parameter is narrowed to `url` and `key`.
  - `spec-2093-playwright-isolation.test.ts`'s config list gains the new config.
  - The interrupt watch is `STOP_WATCH_MS` (4 s), not the plan's 5 s; the suite imports the constant.
  - The CI step runs on port 14106.
  - The phone test types with `keyboard.insertText` (see Lessons, #2124).

## Consultation Feedback

This workspace consults Codex and Claude (`porch.consultation.models`); Gemini is not configured, so
no Gemini lane ran. Under ASPIR's default, the implement phases had no consultation.

### Specify Phase (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: Reusing `AgentStateStore` needs a workspace path, which contradicts "no sentinel". → **Addressed**: named the fixed internal key (`machine-manager` for both parts), which lives only in instances no workspace reader is handed. The ban now covers the workspace store and registry, normalisers, workspace broadcasts and served payloads. The key-free wrapper was weighed and recorded.
- **Concern**: "Opens no event stream" conflicts with the view's conversation stream. → **Addressed**: the constraint now forbids only an `api/events` stream of the pane's own.
- **Concern**: Nothing stops a late report from a previous run. → **Addressed**: "Runs do not mix" and SC16. The store is emptied at every launch, and a report stamped before the run's start is ignored.
- **Concern**: How the setting's first value reaches the pane. → **Addressed**: SC15 (a plain GET at mount, the unreadable control on failure, a re-read after a gap).
- **Concern**: "One root route" vs two routes. → **Addressed**: now "one root route pair".
- **Concern**: "Pass unchanged" forbids necessary test updates. → **Addressed**: SC14 now requires the suites to pass and names changed tests in the PR.

#### Claude (REQUEST_CHANGES)
- **Concern**: The same sentinel contradiction. → **Addressed** as for Codex.
- **Concern**: SC14 cannot hold for `tower-websocket-line.test.ts`, whose fixture URL matches no route. → **Addressed**: the upgrade handler passes scope explicitly, with workspace as the default.
- **Concern**: No criterion for the setting's initial read; the control hides while loading. → **Addressed**: SC15.
- **Smaller points**: `harnessOf`'s null scope, interrupt dispatch across two watches, which `PaneId`, whether the setting event refreshes, the stand-in's identity log. → **Addressed**: each one was written into the spec.

### Plan Phase (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: `beginRun` at `goLive` is too late; a fast first hook would be refused. → **Addressed**: the run begins before `createSession`, and rollback ends it. A test stamps a report between launch and `goLive`.
- **Concern**: The relaunch guard could let an unrelated shellper reset the run. → **Addressed**: the guard is split, and only the live session's key begins a run.
- **Concern**: SC7's named readers need their own tests. → **Addressed**: one test per reader.
- **Concern**: SC9's empty-store state should be tested on the stream. → **Addressed** in Phase 2.
- **Concern (optional cuts)**: the pre-PR screenshots and bundle-size bookkeeping. → **Rebutted** for the screenshots (the architect asked for them in writing); bundle size is now recorded in the PR only.

#### Claude (COMMENT)
- **Concern**: The pane bundle lacks the view's thirteen `--conversation-*` properties. → **Addressed**: set in `pane.css`, with a bundle test that every property read without a fallback is set.
- **Concern**: `withRole`'s early return for directory role files. → **Addressed**: both returns append the reporter, and the negative case tests such a harness.
- **Concern**: SC14's page suites were assigned to no phase. → **Addressed**: named in Phases 2 and 3. Checking this found a test that would silently change meaning (Spec 2141's `lineAndKey`), which was then moved.
- **Concern**: The `connected` hand-off must read `afterGap` before `setStreamConnected`. → **Addressed**, and the page test runs the page's own `setStreamConnected`.
- **Concern**: Emptying the store emits nothing. → **Addressed**: `beginRun`/`endRun` raise a change on the machine store, tested on the store and on an open stream.
- **Smaller points**: kept `findByStateKey`'s arity; cut the scoped refusal words; gave the reason for a config of its own; kept the nudge. → **Addressed**.

### Review Phase (Round 1)

Both reviewers approved.

#### Codex (APPROVE)
- **Concern (nit)**: `playwright.machine-conversation.config.ts` called `STOP_WATCH_MS` 5 s, but it is 4 s. → **Addressed**: the comment is corrected.

#### Claude (APPROVE)
- **Concern**: The same stale 5 s comment. → **Addressed**, as for Codex.
- **Concern**: The SC13 screenshot test waited on "ready", which only the desktop SC2 test writes, so it failed when run alone. → **Addressed**: it sends its own line (one word per width) and waits for that reply. Run alone, the screenshot tests now pass.
- **Concern**: `machineConversationDeps()` makes the workspace deps on first use, and its comment read as if only data were shared. → **Addressed**: the comment now says so. Both scopes' live cards are started with Tower, so the first root-route request starts none.
- **Concern**: `empty()` emits a change on the first `beginRun`, when the store held nothing. → **N/A**: one no-op `state` frame on an open machine stream, harmless.
- **Concern**: The Machine view's nudge on the setting event is narrower than the Desired State's "nothing else". → **N/A**: a deliberate choice, recorded in the plan's rebuttal and asserted by the page test (no refresh, one nudge).
- **Concern**: Every landing-page load pays the bundle growth (+114 KB script, +35 KB gzip). → **N/A**: accepted in the spec's risk table, and the size is reported in the PR.
- Claude's lane reported that the working tree changed while it ran. That was my own fix of the comment above, made while the lane was still running.

## Lessons Learned

### What Went Well

- Making a second instance of each workspace class for machine scope kept isolation structural. No workspace reader had to learn to skip the Machine Manager, and the per-reader tests guard the wiring, not a filter.
- Both review rounds paid for themselves. Each found a real defect before code: the sentinel contradiction, the run beginning too late, the missing colour properties, and a test that would silently change meaning.
- The scripted stand-in behind a wrapper named `claude` let Tower identify Claude Code and add the role, session id and reporter as it would for the real thing. No real harness was a test subject.

### Challenges Encountered

- **Run boundaries.** Where a run begins had to follow the process, not Tower's view of it: before `createSession`, at reconnect, and on a relaunch of the live session. Each needed its own test.
- **Phone typing.** Under Chromium's phone emulation, key presses doubled capitals and spaces in the terminal. A plain terminal fixture reproduced it, so it is the existing touch input (#2124), not this work. The phone test types the way a phone does.
- **Two widths, one agent.** The phone run's Stop first waited on the desktop run's reply text. Only the screenshots showed it. Each width now has its own topic.
- **Windows.** The on-demand Windows run failed 10 unit tests, all in this branch's own tests. I settled each, and none means the reporter is missing from a Windows launch:
  - **Seven launch-argument assertions** (`spec-2041-machine-manager-launch`, `-spawn` ×4, `spec-2041-session-holder` ×3): the test's expectation. The received arguments carry `--settings` with the reporter's settings file, so the reporter is attached on Windows. The path is spelled with forward slashes, as the harness does for every agent (`toShellPath`, #1658; the architect and builder tests already expect that). These tests spelled it with `path.join`. They now use `toShellPath`, as `tower-utils.test.ts` and `spawn-worktree.test.ts` do.
  - **`tower-machine.test.ts`, interrupt routing**: the test's expectation. The workspace watch keys an architect by the directory's normalised path, which on Windows is a drive letter and backslashes. The test expected `/test/workspace`; it now expects `normalizeWorkspacePath(WS)`.
  - **`spec-2041-machine-manager-controls`, the reconnect run** (`future`, not `changed`): a fault in the code, though only a test can hit it. `MachineManagerAgentState` took `now = Date.now` as a default, so the lazily made singleton held the `Date.now` that existed at its first use. Under this file's fake timers, that was an earlier test's fake clock, stopped when that test ended. On the slow runner a later report looked more than 60 s ahead. The default is now `() => Date.now()`. A new unit test makes the holder under one fake clock and uses it under another; it failed (`future`) on macOS before the fix and passes after. In production Tower has no fake clock, so the held function was the real one and the behaviour is unchanged.

- **Merging the machine shell (PR #2232).** It landed after this PR's gate item and changed the same pane. Five files conflicted, each with additions from both sides at the same place. All the hand resolution is in the merge commit, which lists each file. One change had no conflict marker. #2232 wraps the Machine Manager's line in a new `MachinePane`, so the conversation setting store now goes through it. Two of #2232's tests needed the store too. A third handed one `Response` object to every `fetch`; the setting read now consumes that body first, so the test now makes a fresh `Response` per request. One of my tests expected exactly one request at mount; mounting now also reads the shell list.

### What Would Be Done Differently

- Look at every screenshot from the first evidence run before trusting the suite's green. It found a wrong-reason pass that no assertion did.
- Trace each new refusal rule through the existing negative tests while writing the spec, not at plan review.

### Methodology Improvements

- A spec that reuses a class keyed by workspace for a new scope could name its internal key in the template's Constraints from the start. Both spec reviewers spent their first issue on it.
- The landing-page pane bundle and the dashboard share components but not stylesheets. A shared check that a bundle sets every custom property its components read would serve any future bundle (`paneBundle.test.ts` now does it for this one).

## Architecture Updates

- Routed: cold — `codev/resources/arch.md`, The Conversation View: a new paragraph, "The Machine Manager's conversation (Spec 2245)". It covers the `machine-manager` identity, the separate machine-scope store and its runs, the machine lookup and root route pair, connection scope by route, interrupt routing by terminal, and the pane's setting store and `towerEvent`.
- Routed: cold — `codev/resources/arch.md`, The Machine Manager and Machine Scope, Landing page: the global gains `towerEvent`; the page hands it the setting broadcast and never toasts it.
- Routed: cold — `codev/resources/arch.md`, the same paragraph's Page bullet, after merging PR #2232: the Machine Manager's line is `MachinePane`'s Machine Manager tab. It comes back on the view this device left it on, and a shell's tab has no control.
- No hot change. `arch-critical.md` already says a NULL workspace is machine scope, which readers must branch on. This work applies that rule; it adds no new cross-cutting fact.

## Lessons Learned Updates

- Routed: cold — Architecture — [From 2245] To give a new scope a keyed singleton's behaviour, make a second instance that no existing reader is handed, not a sentinel key in the shared one.
  - Applies when: a scope its existing readers must never see needs a class's behaviour; does not apply when: readers should see both.
  - Came from: something that went right (after both spec reviewers caught the contradiction).
- Routed: cold — Architecture — [From 2245] A run boundary for a launched process begins before the process exists, not when Tower marks it live.
  - Applies when: a child process reports per-run state; does not apply when: Tower derives the state itself afterwards.
  - Came from: something that went wrong (in the plan, caught by review).
- Routed: cold — Testing — [From 2245] A tightened rule can make an existing negative test pass for the wrong reason: re-read every negative assertion the rule reaches.
  - Applies when: a change adds a reason to refuse; does not apply when: it only removes one.
  - Came from: something that went right.
- Routed: cold — Testing — [From 2245] Under Chromium's phone emulation, hardware key presses into the Terminal double capitals and spaces; a phone test types with `keyboard.insertText`.
  - Applies when: Playwright runs with `hasTouch`; does not apply when: a real device is the subject.
  - Came from: something that went wrong (found by the test).
- Routed: cold — Testing — [From 2245] One scenario run at two widths against one shared agent needs its own inputs per width.
  - Applies when: a parameterised test reuses a live agent; does not apply when: each run gets a fresh one.
  - Came from: something that went wrong (caught by looking at the evidence).
- Routed: cold — Testing — [From 2245] Spell an expected path with the helper the code under test uses (`toShellPath`, `normalizeWorkspacePath`), never `path.join` alone.
  - Applies when: the code transforms the path; does not apply when: it passes it through unchanged.
  - Came from: something that went wrong (caught by the on-demand Windows run).
- Routed: cold — Testing — [From 2245] A clock default taken by reference (`now = Date.now`) on an object made lazily holds whatever clock existed at its first use.
  - Applies when: a singleton made on first use takes a clock default; does not apply when: the object is made at module load or always handed a clock.
  - Came from: something that went wrong (caught by the Windows run).
- Routed: cold — UI/UX — [From 2245] A second bundle that reuses a component must set every custom property the component reads; check it on the built stylesheet.
  - Applies when: a component renders in a bundle other than its home; does not apply when: the property is read with a fallback.
  - Came from: something that went wrong (in the plan, caught by review).
- No hot change: each lesson is subsystem-narrow, and `lessons-critical.md` is full of broader ones.

## Flaky Tests

No flaky tests encountered.

## Follow-up Items

- **#2124** (open): under phone emulation, hardware key presses into a terminal send a capital and every space twice. Shift+letter capitals were added there as a comment, with fixture steps. A real tablet with a keyboard needs a device to tell. Not fixed here.
- A Machine Manager started before this version has no reporter until it is restarted (`afx manager restart`, or Stop then Start). Until then its view says "State not known yet" and Stop is disabled. The release notes could say so.
- SC5 at page level, on a second real harness, would need that harness's sign-in stub on the scratch Tower.
