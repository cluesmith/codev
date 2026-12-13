# aspir-2245 thread: Machine Manager pane gets the conversation view

## 2026-12-12 — Specify

- Read the pane (`MachineManagerPane` renders a bare `Terminal`), `AgentPane`, the conversation
  server (workspace-only lookup and routes) and Spec 2141's line channel.
- Finding 1: from the landing page the view's relative URLs land on a root `/api/conversation/…`
  that does not exist; the Machine Manager's terminal is (by design) in no workspace's registry,
  so every lookup misses it.
- Finding 2: the Machine Manager reports no lifecycle (no reporter on its launch, no identity kind),
  so Stop (enabled only while `working`), the live card and `/clear` following would not work.
- Told the architect both, and that the issue's "no button with the setting off" conflicts with
  #2226 / baked decision 1. Architect's answers (23:57 UTC): yes to a `machine-manager` reporter
  identity with a separate machine-scope in-memory store and one root route pair; the control
  shows with the setting off as agent tabs do (issue being corrected); fix the landing page's
  raw-JSON toast of the setting broadcast in place, with a test.
- My decision, asked of me by the architect: a Machine Manager started before this version is
  offered the view without turn state ("State not known yet", Stop disabled), not hidden — Tower
  cannot tell it apart from one that has not reported since a Tower restart.
- Line channel: a connection's scope is its route. Root route takes lines only for the Machine
  Manager; workspace routes never for it. A tightening for root-route connections to workspace
  agents (none in-tree send lines that way).

## Plan (2026-12-12)

Four phases, one commit each: machine-scope lifecycle reporting → machine-scope conversation server
→ pane through AgentPane → end to end on a scratch Tower (own config, CI step on 14106).

Plan review, iteration 1 (Codex REQUEST_CHANGES, Claude COMMENT). All key issues held up against
the tree, and the plan is revised:
- The run must begin before the Machine Manager's process is created, not at `goLive`, which runs
  after the replay wait. Otherwise the first turn's hooks are lost.
- The relaunch guard is split, so only the Machine Manager's own session resets its run.
- Emptying the machine store must raise a change event. On a relaunch the terminal is the same, so
  an open view would otherwise keep showing `working`.
- The pane bundle lacks the view's thirteen `--conversation-*` colour properties (set only in the
  dashboard's index.css). They are added to the pane, with a bundle test that every property read
  is set.
- `withRole` has an early return (directory role files) that must also append the reporter.
- One existing page test would silently change meaning: Spec 2141's `lineAndKey` sends its
  control-only line over the root route, which will now refuse workspace agents for scope. That
  call moves to the workspace route.

Plan sent to the architect; their word (2026-12-13 00:21 UTC): build it. Keep in view: merge main
when the machine-shell PR lands and re-run the suite; send the four screenshots when the pane first
works, before the PR; stop at the pr gate.

## Phase 1: machine_lifecycle_reporting (2026-12-12)

- `AgentLaunchIdentity` gains `{ kind: 'machine-manager' }`; `WorkspaceLaunchIdentity` names the other
  two, and `resolveAgentIdentity` takes only those, so its architect branch can never see the new kind.
- `agent-state/machine-scope.ts`: a holder with its own `AgentStateStore`, keyed by the fixed
  `MACHINE_SCOPE_KEY`, and runs (`beginRun`/`endRun` empty the store and raise one change on the
  machine store only; `apply` answers `no-run` / `previous-run` / the store's outcome).
- The lifecycle route branches on the kind before resolving: `no-run` → 404 `UNKNOWN_AGENT`,
  `previous-run` → 204, `future` → 400. The reporter script names the Machine Manager when
  `CODEV_MACHINE_MANAGER` is exactly `1` and no builder or architect identity is set.
- `machine-manager.ts`: `withRole` (both returns) and `resumeLaunch` append the reporter; a run begins
  before `createSession`, at reconnect before `goLive`, and on a relaunch of the live session (before
  the profile check); it ends on rollback, a failed `createSession`, `dropLive` and shutdown.
- Surprise: `serveAgentState` serves `null` (no row) for an agent with no report, not a row with
  `activity: null`. The plan's wording for the holder test was off; the test asserts the empty store
  and the null served state. Phase 2's stream test is where `state { activity: null }` belongs.
- Tests changed in meaning (to name in the PR): six existing assertions pinned the Machine Manager's
  exact launch args and now include `--settings <reporter>`: `spec-2041-machine-manager-launch`
  (claude row), `spec-2041-machine-manager-spawn` (#2066 crash relaunch), `spec-2041-session-holder`
  (three), and `spec-2041-machine-manager-session.e2e` (five, on its scratch Tower).
- The worktree had no `node_modules`; installed with `pnpm install --offline --frozen-lockfile`
  (local store only, nothing downloaded).

## Phase 2: machine_conversation_server (2026-12-12)

- `conversation/machine-agent.ts`: `MachineManagerAgentLookup` finds the live Machine Manager's terminal
  and nothing else (a workspace agent's, a machine shell's, an exited Machine Manager's terminal are
  not found). Kind `machine-manager`, id `machine-manager`, store key `MACHINE_SCOPE_KEY` twice. Harness
  by the mailbox's profile resolver for the `machine-manager` agent, launch session from its record,
  both remembered for `AGENT_MEMO_MS`.
- `agents.ts`: `ConversationAgentKind` gains `machine-manager`; the workspace directory's own kinds
  are now `WorkspaceAgentKind`, so its launch-session branch can never see the machine kind.
  `ConversationAgent.kind` (types) gains it too.
- `conversation/tower.ts`: machine streams (cap 16), entries, live cards and interrupt watch on the
  machine-scope store, sharing only the record readers, counters, setting and Claude home.
  `isClaudeCodeTerminal(id, scope)` branches on scope; `interruptWritten` routes by terminal (the live
  Machine Manager's arms the machine watch). The machine live cards start and stop with Tower's.
- `tower-routes.ts`: root `GET /api/conversation/:id/stream|entries` (400 `INVALID_TERMINAL_ID` for an
  undecodable id). Workspace route untouched.
- `tower-websocket.ts`: the root `/ws/terminal/:id` upgrade is machine scope, the workspace upgrade
  workspace scope; a connection opened without one is workspace scope, as before.
- Callers of the changed functions (grep across packages and apps): `tower-websocket.ts` and
  `tower-routes.ts` (interrupts, unchanged signature), and the tests. No web code switches on the
  agent kind.
- Test changed in meaning, to name in the PR: `spec-2141-input.test.ts`'s `lineAndKey` now names the
  route; the control-only line to the architect goes by the workspace route (where it still tests
  content), and the codex and shell calls are refused on both routes.
- `stopConversationView` also drops the machine lookup, so a test's remembered harness never leaks
  into the next (found by the scope matrix failing on a codex case).
- Verified: build passes; the unit files around the change (routes, websocket, conversation, agent
  state, Spec 2041) 57 files, 1831 tests passed; the real-Tower conversation suite
  (`playwright.conversation.config.ts`, scratch Towers on their own ports) 94 passed, 16 skipped
  (evidence-only), the changed `spec-2141-input` call included. No stray processes after.

## Phase 3: pane_conversation_view (2026-12-12)

- `MachineManagerPane` renders its terminal through `AgentPane` (tab id `machine-manager`, pane `left`,
  the harness from the Machine Manager's state, `allowImagePaste={false}`); header, idle text and Start
  unchanged. `AgentPane` passes `allowImagePaste` on only when set.
- Setting: `useConversationSettingFrom(store)` split out of `useConversationSetting()` (the dashboard's
  is that plus its `useSSE`, unchanged). Deviation from the plan's wording: the pane API makes the
  bundle's one `ConversationSettingStore` and hands it to the pane as a prop, instead of the module
  singleton `conversationSettingStore()`. Same one store per bundle; tests get a fresh store each.
- Pane API gains `towerEvent(payload, afterGap)` → `store.onEvent`. The landing page's
  `handleTowerEvent` hands it the setting broadcast (no toast, no notification, no refresh; the Machine
  view's nudge kept) and `{ type: 'connected' }` with `afterGap` read before `setStreamConnected`
  overwrites it, through a guarded `handToPane`.
- `pane.css`: the thirteen `--conversation-*` properties with the dashboard's values, and
  `.codev-mm-pane__body > .agent-pane` filling the body. The bundle test's new check (every `var(--x)`
  read with no fallback is set in the stylesheet) passes; no property read before this change failed it.
- Bundle size, one-off `vite build -c vite.pane.config.ts`: script 1,126,550 → 1,240,392 bytes
  (336,576 → 371,652 gzip); stylesheet 68,267 → 79,597 (11,733 → 13,976 gzip). The view is inlined
  (no `import(`), as the bundle test requires.
- Tests changed in meaning, to name in the PR:
  - `MachineManagerPane.test.tsx`: `renderPane` takes a setting store, by default one whose read has not
    answered, so the Spec 2041 cases see the header alone as before (the control has its own
    `role="status"` span, which `getByRole('status')` would otherwise find twice).
  - `machine/MachineView.test.tsx`: the global's keys now include `towerEvent`.
  - `spec-2045-tower-page.test.ts`: `runEvent` evaluates the page's own `setStreamConnected` (so a
    hand-off reading `streamConnected` after it fails the test) and records `handToPane`.
- Local note: the web suite needs `NODE_OPTIONS=--no-experimental-webstorage` under Node 26 (lessons
  #1819/2202); without it `AgentPane.test.tsx` fails on main too.
- Verified: web suite 105 files, 1757 passed, 1 skipped; web `check-types` clean; codev build passes;
  codev unit files near the change (tower page, pane assets, pane route) 87 passed; the landing-page
  suites (`playwright.machine-manager.config.ts`, scratch Towers on their own ports) 87 passed, 4 skipped
  (the opt-in screenshot tests). No stray processes after.

## Phase 4: machine_conversation_e2e (2026-12-12)

- New suite `spec-2245-machine-conversation.test.ts` on one scratch Tower
  (`playwright.machine-conversation.config.ts`, its own HOME, agent-farm and socket directories; never
  4100). Its Machine Manager is the scripted stand-in through a wrapper named `claude`
  (`machine-conversation-tower.ts`), so Tower identifies Claude Code from the command and adds the role,
  `--session-id` and the reporter's `--settings`; the stand-in runs the reporter's hooks. A workspace
  architect (the conversation suite's echo stub) for the isolation checks.
- Scenarios: SC1–SC4 at desktop 1440×900 and phone 390×844; SC6 both ways (HTTP 404s with the 400
  controls by each scope's own route, and the line channel by sockets of the test's own); SC11 with
  notifications allowed and every toast counted; SC13 screenshots to `MACHINE_CONVERSATION_EVIDENCE`.
  The first test reads the stand-in's start line: hooks for `UserPromptSubmit` (the reporter's), and
  `CODEV_MACHINE_MANAGER=set`, no architect identity.
- Deviations from the plan, to name in the PR:
  - a teardown module of its own (`machine-conversation-teardown.ts`), as each own-config suite has;
  - `lineAndKey` moved from `spec-2141-input.test.ts` into `conversation-suite.ts`, shared by both
    suites (unchanged body; its `site` parameter narrowed to `url` and `key`);
  - `spec-2093-playwright-isolation.test.ts`'s list of configs gains the new one (its Tower sets the
    empty usage home, which that test checks);
  - the interrupt watch is `STOP_WATCH_MS` (4 s), not the plan's 5 s; the suite imports the constant.
- Found while writing it, outside this work: under Chromium's phone emulation, hardware key presses into
  a terminal send a capital and every space twice (`RReply  with  only`). Reproduced on apps/web's plain
  terminal fixture (a temporary spec, deleted), so it is `Terminal.tsx`'s touch input (#1883/#1886),
  unchanged here. A real iPad with a keyboard needs a device to tell. It is #2124 (open, the doubled space);
  Shift+letter capitals were new, and are added there as a comment with the fixture steps, on the
  architect's word to file it (a new issue would have duplicated #2124). Not fixed here. The phone test
  types the way a phone does, by the soft keyboard's committed text (`keyboard.insertText`).
- Caught by the screenshots: the phone run's SC3 first waited on the desktop run's reply text, so its Stop
  landed before any output. Each width now has its own topic, and the test checks exactly one partial
  reply and an empty box.
- SC11 before and after, by hand, once (a scratch Tower on its own port, Machine Manager off; main's
  `tower.html` served in its place for "before"): main shows two toasts, `Conversation view:
  {"conversationView":"off"}` and `…"on"}`; this branch shows none.
- Verified: the suite 14 passed (third run; the first two found the issues above); the new and touched
  test files typecheck clean with a scratch tsconfig (the build excludes `__tests__`). No stray processes;
  the run folders removed.

## Review (2026-12-13)

- `main` merged after phase 4 (PR #2246, bugfix-2244; no file overlap). Build and the codev unit suite
  re-run on the merged head before the PR.
- Review written (`codev/reviews/2245-machine-manager-pane-offer-the.md`). Cold tier only: arch.md gains
  "The Machine Manager's conversation (Spec 2245)" under The Conversation View, plus the landing page's
  `towerEvent`. lessons-learned.md gains six [From 2245] entries (Architecture 2, Testing 3, UI/UX 1). No hot change.
- Screenshots committed beside the review, as Spec 2209's were. The desktop shots showed this machine's
  load, memory and disk on the Overview, so that block is blanked before commit; the phone shots show none.
- PR #2232 (machine shell) still open, so no second merge of `main` yet.
- PR #2247 opened; Codex and Claude both APPROVE. Their nits fixed in place: a stale 4 s comment, the
  screenshot test now sends its own line (it had depended on SC2's "ready", so failed alone), and the
  machine deps comment. Dashboard E2E dispatched on the branch: green, the new step included.
- Windows (run 49057265965 on 5efe690c): 10 unit failures, all in this branch's own tests. Settled each:
  - 7 launch-argument assertions: the expectation. The reporter is attached; its `--settings` path is
    forward-slashed by `toShellPath` (#1658) as for every agent, and the tests spelled it with `path.join`.
  - `tower-machine.test.ts`: the expectation. The workspace key is normalised (drive letter on Windows).
  - the reconnect-run test (`future`): a code fault only a test can hit. The lazily made machine holder
    took `now = Date.now` by reference and kept an earlier test's stopped fake clock. Now `() => Date.now()`;
    a new unit test reproduces it on macOS (failed before, passes after).
  - Also fixed type errors in this branch's Phase 1 tests (nothing typechecks test files). Two errors
    that `main`'s copies already have are left alone.
- Windows rerun on 25c09c949: green. The human approved the `pr` gate on terms: PR #2232 (machine shell)
  merges first, then this branch merges `main`, re-runs, and the architect looks at the combined pane
  before the merge.
- PR #2232 landed (main 6d13cdf73). Merge commit 7c32b11a6 holds only the resolution: five conflicted
  files (tower.html, MachineManagerPane.tsx, paneApi.tsx, MachineManagerPane.test.tsx, arch.md), each with
  additions from both sides at the same place, plus `MachinePane` taking the setting store and passing it to
  the Machine Manager's line, and two of #2232's tests given what they now need. Build, web typecheck, web
  suite and codev unit passed on it before it was committed.
- A follow-up commit adds the combined check to the scratch-Tower suite: with a machine shell open, the
  strip reads Machine Manager | Shell 1 | + Shell. The shell's tab has no conversation control; the Machine
  Manager's keeps its control and conversation, and comes back on it after visiting the shell. Machine shells
  there are `/bin/sh` with a plain prompt. 16/16 passed; six new screenshots in the review folder.

## Verify (2026-12-13)
- The human approved the `pr` gate (relayed by the architect after reading the merge commit and the
  combined screenshots); `porch approve 2245 pr` run with the human-approved flag. Verify-approval not asked.
- Ran: a clean `pnpm build` of the head `d872724ad` (e8944a652 plus porch's phase record), then that
  build's Tower on a scratch port with its own HOME, agent-farm and socket directories (never 4100), its
  Machine Manager the scripted Claude Code stand-in, driven in Chromium by
  `playwright.machine-conversation.config.ts`: 16/16 passed, nothing left listening.
- Saw, at 1440×900 and 390×844: the pane's Conversation control on the Machine Manager's terminal; its
  conversation from the record; a typed line reaching it and the reply shown; Stop ending a long reply; no
  toast for the setting broadcast. With a machine shell open, the strip reads Machine Manager | Shell 1 |
  + Shell (the phone switch "Manager and shells"); Shell 1's tab shows a `$` prompt and three terminal
  controls, no Conversation control; the Machine Manager's tab shows the fourth control, and its
  conversation (the word sent, then the reply), coming back on it after Shell 1 was visited.
