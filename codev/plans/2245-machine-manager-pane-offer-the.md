# Plan: Machine Manager pane: offer the conversation view (and its typing box) as agent tabs do

**Specification**: [codev/specs/2245-machine-manager-pane-offer-the.md](../specs/2245-machine-manager-pane-offer-the.md)

## Executive Summary

The spec's Approach 1, approved by the architect on 2026-12-12:

- The Machine Manager reports its lifecycle under a new `machine-manager` identity kind.
- Those reports go into a machine-scope agent-state store instance that no workspace reader holds.
- Spec 2136 and 2141's server classes (conversation streams, entries handler, live cards, interrupt
  watch) are each made a second time for machine scope, given only a Machine Manager lookup and that
  store.
- One root route pair serves its conversation, and the line channel learns which route a connection
  came by.
- The pane renders its terminal through `AgentPane` and gets the setting from the landing page's
  own stream.

There is no database change. The work is ordered server-first:

1. Turn state exists.
2. Tower serves the conversation from that state.
3. The pane shows it.
4. A real scratch Tower proves the whole path.

Each phase is one commit and leaves `main`'s behaviour for workspaces unchanged.

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "machine_lifecycle_reporting", "title": "The Machine Manager reports its lifecycle into a machine-scope store"},
    {"id": "machine_conversation_server", "title": "Tower serves the Machine Manager's conversation and lines in machine scope"},
    {"id": "pane_conversation_view", "title": "The Machine Manager's pane renders through AgentPane, with the setting from the landing page"},
    {"id": "machine_conversation_e2e", "title": "End to end on a scratch Tower whose Machine Manager is the scripted stand-in"}
  ]
}
```

## Phase Breakdown

### Phase 1: The Machine Manager reports its lifecycle into a machine-scope store

**Dependencies**: None

#### Objective

Give the Machine Manager turn state that the view can read (working, needs input, idle, its
session, its record), held apart from every workspace reader. On its own, this phase makes Tower
hold the Machine Manager's state from its own reports, which the unit tests show.

#### Files to Create / Modify

- `packages/types/src/agent-state.ts`:
  - `AgentLaunchIdentity` gains `{ kind: 'machine-manager' }`, with no other keys.
  - Add a `WorkspaceLaunchIdentity` type: the builder and architect members.
- `packages/codev/src/agent-farm/servers/agent-state/identity.ts`: `resolveAgentIdentity` takes
  `WorkspaceLaunchIdentity`. Its `else` branch is the architect's today, and must never see the
  new kind.
- `packages/codev/src/agent-farm/servers/agent-state/machine-scope.ts` (new): the machine-scope
  holder.
  - `MACHINE_SCOPE_KEY = 'machine-manager'`, the fixed internal key for both parts of the store's
    key. Its doc comment says the key never leaves the machine-scope instances.
  - A class holding its own `AgentStateStore` instance and the current run's start (`null` while no
    run).
  - `beginRun(at)`: empties the store and records the start.
  - `endRun()`: empties the store and clears the start.
  - `apply(event)`: answers `'no-run'`, `'previous-run'` (an `at` before the run's start, ignored),
    or the store's own `ApplyOutcome`.
  - `store`, for the machine-scope conversation pieces of phase 2.
  - A Tower-wide instance, `machineManagerAgentState`, created on first use.
- `packages/codev/src/agent-farm/servers/agent-state/route.ts`:
  - `parseIdentity` accepts `{ kind: 'machine-manager' }` with only the `kind` key.
  - `handleAgentLifecycle` branches on that kind before `deps.resolve`, applying the report through
    a new dep, `machine: { apply(event) }`. `'no-run'` answers 404 `UNKNOWN_AGENT`, as for any agent
    Tower does not know. `'previous-run'` answers 204, as an ordering-stale report does today.
    `'future'` answers 400 `AT_IN_FUTURE`, as today. The workspace path is untouched.
- `packages/codev/src/agent-farm/servers/tower-routes.ts`: the `POST /api/agent-lifecycle` entry
  passes `machine: machineManagerAgentState()`.
- `packages/codev/src/agent-farm/utils/lifecycle-reporter.ts`: in the generated script's
  `launchIdentity()`, after the builder and architect checks, `CODEV_MACHINE_MANAGER === '1'` gives
  `{ kind: 'machine-manager' }`. Any other value gives nothing. The module's doc comment names the
  third identity.
- `packages/codev/src/agent-farm/servers/machine-manager.ts`:
  - `withRole` and `resumeLaunch` append the reporter's injection (`resolveLifecycleReporterInjection`
    on the shell's harness: `--settings <path>` for Claude Code, nothing for a harness without one).
    These two builders make every argument list: the fresh start, the resume, the crash-loop
    fallback, the fresh rerun after a clean exit, the crash relaunch, and the restart options built at
    reconnect.
  - `goLive` calls `beginRun(now)`.
  - `onHarnessRelaunch` calls `beginRun(now)` before its early return, so a relaunch of a harness
    with no screen profile is a new run too.
  - `dropLive` and `shutdownMachineManager` call `endRun()`.

#### Deliverables

- [ ] The identity kind, the reporter's reading of it, and the route's branch.
- [ ] The machine-scope holder with runs.
- [ ] The Machine Manager's launches carry the reporter, and its lifecycle begins and ends runs.
- [ ] Tests for this phase (below).

#### Acceptance Criteria

- [ ] SC8: every argument list the Machine Manager launches with, and the reconnect restart options,
  carry the reporter's `--settings` for Claude Code, and nothing for a harness without an injection.
- [ ] SC16: a report from before the run's start is ignored after the store is emptied, and a new
  session id with a newer `at` in the same run supersedes.
- [ ] SC7 (store half): a Machine Manager report changes nothing in the workspace `agentStateStore`
  and raises nothing on it. `agentStateStore.agents()` (the liveness sweep's input) never lists it.
  `serveAgentState` for every workspace agent is unchanged by it.
- [ ] `pnpm build` and the unit tests pass.

#### Test Plan

- `packages/codev/src/agent-farm/servers/agent-state/__tests__/machine-scope.test.ts` (new):
  - no run gives `no-run`;
  - `beginRun` then a report applies;
  - `at` before the start gives `previous-run`, including after `endRun` then `beginRun`;
  - `/clear` (a new session, newer `at`) supersedes;
  - `endRun` empties;
  - the store's events carry `MACHINE_SCOPE_KEY`, and the workspace singleton heard nothing (a
    listener on `agentStateStore` sees no event).
- `agent-state/__tests__/route.test.ts` gains:
  - `machine-manager` parses, and extra keys are refused;
  - applied through `machine`, with `resolve` never called;
  - 404 with no run, 204 for a previous run, 400 for the future.
- The lifecycle reporter's script test (the one that runs `LIFECYCLE_REPORTER_SCRIPT` with fixture
  stdin) gains:
  - `CODEV_MACHINE_MANAGER=1` alone posts `{ kind: 'machine-manager' }`;
  - `=2` posts nothing;
  - a builder or architect identity set beside it still wins.
- The Machine Manager's launch tests (`machine-manager*.test.ts`, found by grep) gain:
  - `resolveMachineManagerLaunch` (fresh and resume) and its `fallback`, `freshLaunchFor().next()`,
    `crashRelaunchFor().next()` and `buildMachineManagerRestartOptions` all include `--settings` and
    the reporter's settings path for the claude shell;
  - none include it for a harness without `buildLifecycleReporterInjection`.

  The reporter is installed into a temporary directory (`resolveLifecycleReporterInjection`'s `dir`,
  or the module's existing test seam), never under the person's `~/.agent-farm`.
- A unit test drives `goLive`, `stopOnce` and a relaunch event through the module's test seams,
  and asserts `beginRun` and `endRun` were called.

### Phase 2: Tower serves the Machine Manager's conversation and lines in machine scope

**Dependencies**: Phase 1 (the machine-scope store and its runs)

#### Objective

`GET /api/conversation/{terminalId}/stream|entries` at the root serve the live Machine Manager's
conversation and nothing else. Its line channel takes lines and keys only on a connection by the
root route. Its live cards and interrupt watch act on the machine-scope store. Workspace behaviour
is unchanged.

#### Files to Create / Modify

- `packages/types/src/conversation.ts`: `ConversationAgent.kind` gains `'machine-manager'`.
- `packages/codev/src/agent-farm/servers/conversation/agents.ts`:
  - `ConversationAgentKind` gains `'machine-manager'`.
  - `lookup`'s launch-session branch keeps its two workspace kinds. The machine kind is built only
    by the new lookup below.
- `packages/codev/src/agent-farm/servers/conversation/machine-agent.ts` (new):
  `MachineManagerAgentLookup`, with the three methods the reused classes call.
  - `lookup(_scope, terminalId)`: the live Machine Manager's terminal is found, as
    `{ kind: 'machine-manager', id: 'machine-manager', stateKey: { workspacePath: MACHINE_SCOPE_KEY, agentId: MACHINE_SCOPE_KEY } }`.
    Any other terminal (a workspace agent's, a machine shell's, an exited Machine Manager's) is
    `{ found: false }`.
  - `findByStateKey(key, agentId)`: the Machine Manager only when both are `MACHINE_SCOPE_KEY`.
  - `agentOfTerminal(terminalId)`.
  - Its inputs:
    - the live terminal id, from `machineManagerPresence()`, which avoids the import cycle the
      presence module exists for;
    - the session, from the terminal manager;
    - the harness, from `resolveProfileForSession(session, { kind: 'machine-manager', scope: null, name: null })?.app`;
    - the launch session, from `getMachineManagerRecord()?.sessionId`;
    - `cwd`, from the session.

    Harness and launch session are remembered for `AGENT_MEMO_MS` per terminal, as the workspace
    directory does.
- `packages/codev/src/agent-farm/servers/conversation/tower.ts`:
  - Machine-scope pieces, made on first use: a `ConversationDeps` whose `agents` is the lookup above
    and whose `store` is `machineManagerAgentState().store`. It shares the record-reader registry,
    counters, setting and Claude home, which are path-keyed and hold no agent.
  - A `ConversationStreams` with cap `MACHINE_CONVERSATION_STREAM_CAP = 16`: a handful of pages on
    one agent. This keeps the Tower-wide total bounded.
  - A `LiveCards` and an `InterruptWatch` on the machine store.
  - Exported `handleMachineConversationStream(req, res, log, terminalId, url)` and
    `handleMachineConversationPage(…)`. They pass `MACHINE_SCOPE_KEY` as the reused handlers' scope
    argument, which the machine lookup ignores.
  - `isClaudeCodeTerminal(terminalId, scope)`: `scope.kind === 'machine'` answers whether the
    terminal is the live Machine Manager's, as Claude Code. Workspace scope (the default) is today's
    check.
  - `interruptWritten(terminalId, at)` routes by terminal: the live Machine Manager's arms the
    machine watch, any other the workspace watch.
  - `startConversationLive` also starts the machine live cards. `stopConversationView` stops and
    drops every machine piece.
- `packages/codev/src/agent-farm/servers/tower-routes.ts`: a root pattern match
  `^/api/conversation/([^/]+)/(stream|entries)$`, beside the other pattern routes. An undecodable id
  answers 400 `INVALID_TERMINAL_ID`, as the workspace route does. The rest goes to the machine
  handlers. The workspace route is untouched.
- `packages/codev/src/agent-farm/servers/tower-websocket.ts`:
  - `handleTerminalWebSocket(ws, session, req, scope = { kind: 'workspace' })`.
  - The direct `/ws/terminal/:id` upgrade passes `{ kind: 'machine' }`. The workspace upgrade passes
    `{ kind: 'workspace' }`.
  - The `LineChannel`'s `isClaudeCode` calls `isClaudeCodeTerminal(session.id, scope)`.
  - The raw input path, sizes and replay are untouched.
- `packages/codev/src/agent-farm/servers/conversation/input/line-channel.ts`: the refusal's log words
  name the scope ("its terminal is not the Machine Manager's" on a machine connection). No change
  to the protocol.

Repository-wide search before editing: `grep -rn "isClaudeCodeTerminal\|handleTerminalWebSocket\|interruptWritten\|ConversationAgentKind\|ConversationAgent\b"`
across `packages` and `apps`. Every caller found is listed in the commit and updated or confirmed
unchanged. The current callers are `tower-websocket.ts` and `tower-routes.ts`, and the tests.

#### Deliverables

- [ ] The machine lookup, the machine-scope conversation pieces, the root route pair, the scoped line
  channel, and interrupt routing.
- [ ] Tests for this phase (below).

#### Acceptance Criteria

- [ ] The root routes serve the live Machine Manager's conversation from a fixture record. They
  answer:
  - `403 SETTING_OFF`, or hello `setting-off`, with the setting off;
  - 404 for any other terminal;
  - `not-claude-code` for another harness;
  - 400 for a bad id;
  - 405 for a non-GET.
- [ ] SC6 at unit level: all four route and scope combinations refuse, with nothing written.
- [ ] Spec 2136's and 2141's existing unit suites pass, `tower-websocket-line.test.ts` included,
  whose connection has no scope and so is workspace scope.
- [ ] An Esc to the Machine Manager's terminal arms only the machine watch.
- [ ] `pnpm build` and the unit tests pass.

#### Test Plan

- `conversation/__tests__/machine-agent.test.ts` (new):
  - found only for the live terminal;
  - a workspace terminal id, a shell, an exited id and no presence are not found;
  - harness from the profile resolver (stubbed);
  - launch session from the record (stubbed);
  - `findByStateKey` only for the internal key.
- `conversation/__tests__/stream.test.ts` gains a machine-deps case: a `ConversationStreams` built
  with the machine lookup and a private store streams a fixture record. A `state` change on the
  machine store reaches it. A change on a second store (standing for the workspace one) does not.
- `conversation/__tests__/` entries-route coverage gains the same machine-deps case.
- `tower-routes` conversation tests (found by grep for `conversation/` in `__tests__/tower-routes*.test.ts`)
  gain the root pattern:
  - dispatch to the machine handler;
  - 400 on a bad id;
  - a workspace terminal id answers 404, with the Machine Manager live.
  - the workspace route with the Machine Manager's id answers 404.
- `tower-websocket-line.test.ts` gains the scope matrix, with a stubbed `isClaudeCodeTerminal`
  replaced by the real one over stubbed directories:
  - the Machine Manager on Claude Code over a machine connection: taken;
  - the Machine Manager on another harness: `rejected`;
  - a machine connection to a workspace Claude Code agent: `rejected`;
  - a workspace connection to the Machine Manager: `rejected`;
  - a connection with no scope: as before.
- An interrupt routing test: `interruptWritten` with the Machine Manager's id arms the machine watch
  (a spy) and not the workspace one, and the reverse for an architect's id.

### Phase 3: The Machine Manager's pane renders through AgentPane, with the setting from the landing page

**Dependencies**: Phase 2 (the root routes the pane's view reads)

#### Objective

The pane shows the same control, view and box as an agent tab. The setting is read once at mount
and kept current from the landing page's stream. The landing page stops toasting the setting's
broadcast.

#### Files to Create / Modify

- `apps/web/src/components/AgentPane.tsx`: an optional `allowImagePaste?: boolean`, passed to
  `Terminal` only when set (`{...(allowImagePaste === undefined ? {} : { allowImagePaste })}`). Agent
  tabs get exactly today's props.
- `apps/web/src/conversation/useConversationSetting.ts`:
  - split out `useConversationSettingFrom(store)`, which subscribes, starts the one read and gives
    `set` and `retry`, without opening `api/events`;
  - `useConversationSetting()` becomes that plus today's `useSSE(onEvent)`, so the dashboard is
    unchanged.
- `apps/web/src/pane/MachineManagerPane.tsx`:
  - while there is a terminal, render
    `<AgentPane tabId="machine-manager" terminalId={terminalId} harness={state.harness} pane="left" active setting={setting} wsPath={paneSocketPath(…)} allowImagePaste={false} onPermanentClose={reread} />`
    keyed by terminal id, as today;
  - the header and idle text are unchanged;
  - the setting comes from `useConversationSettingFrom(conversationSettingStore())`, the bundle's
    own store instance.
  - The module comment says the pane opens no `api/events` stream of its own, and that the view's
    conversation stream is the view's.
- `apps/web/src/pane/paneApi.tsx`: the pane API gains `towerEvent(payload: unknown, afterGap: boolean)`.
  It hands a `conversation-view-setting` event, or a `connected` frame after a gap, to the pane's
  setting store (`store.onEvent(payload, { afterGap })`, the store's existing method). It answers
  nothing and never throws on a payload it does not take.
- `apps/web/src/pane/pane.css`: the body lays out `AgentPane` at full height, scoped under
  `.codev-mm-pane` as every rule there is.
- `packages/codev/templates/tower.html`, in `handleTowerEvent`:
  - for `connected`, it hands `{ type: 'connected' }` to the pane with `afterGap` true when
    `streamConnected` was `false` (the stream had failed), and false on the first connect (`null`);
  - for `conversation-view-setting`, it hands the event to the pane and returns: no nudge, no toast,
    no notification and no refresh, since nothing in the status changed.

  Both go through a guarded helper, `handToPane(data, afterGap)`, which does nothing when the pane is
  not mounted or has no `towerEvent` (an older bundle) and logs a throw, as `updateMachineManagerPane`
  does.

Repository-wide search: `grep -rn "useConversationSetting\|codevMachineManagerPane\|handleTowerEvent"`
in `apps`, `packages` and `codev-skeleton`, to update or confirm every consumer. These are the
dashboard App, the pane fixture pages in the e2e tests (`spec-2041-pane.test.ts`'s fixture calls
only `mount` and `update`, so it is unchanged) and the landing page tests.

#### Deliverables

- [ ] `AgentPane` pass-through, the split setting hook, the pane on `AgentPane`, the pane API hand-off,
  and the landing page's hand-off with the toast fix.
- [ ] The pane bundle's size before and after, recorded in the commit message and the PR.
- [ ] Tests for this phase (below).

#### Acceptance Criteria

- [ ] SC10, SC15 and SC11 at unit level.
- [ ] SC5's page half: no control for a non-Claude harness.
- [ ] SC12's page half: the pane renders a bare terminal for no harness.
- [ ] `apps/web/__tests__/machine/paneBundle.test.ts` passes: one script and one stylesheet, no
  `import(`, no `eval` or `Function` constructor, no `data:` font, no class or animation the Tower
  page uses.
- [ ] The dashboard's `AgentPane` and setting tests pass unchanged.
- [ ] `pnpm build` (web and codev) and the unit tests pass.

#### Test Plan

- `apps/web/__tests__/MachineManagerPane.test.tsx` (the shared `Terminal` stub stays; `AgentPane`
  is real):
  - with `harness: 'claude'` and the setting read as on, the Conversation control is present;
  - with `harness: 'codex'` or `null`, it is absent;
  - with no terminal, only the idle text;
  - the terminal props still carry `allowImagePaste: false` and the root socket path from `/`,
    `/index.html` and `/t/<tower>/`;
  - the setting read failing shows the control's unreadable state;
  - `towerEvent` with a setting payload changes the control;
  - `towerEvent` with `connected` and `afterGap: true` reads again (a fetch spy);
  - Start and the status line behave as today's tests already assert.
- `apps/web/__tests__/AgentPane.test.tsx`: without `allowImagePaste`, the `Terminal` props carry no
  such key; with it, they do.
- `packages/codev/src/agent-farm/__tests__/spec-2045-tower-page.test.ts`: `runEvent` gains a
  `handToPane` spy.
  - `conversation-view-setting` gives no toast, no notification, no refresh and no nudge, and
    exactly one hand-off;
  - `connected` after a `false` stream hands off with `afterGap: true`, and the first `connected`
    hands off with `false`;
  - the existing cases are unchanged.
- `apps/web/__tests__/machine/paneBundle.test.ts`: unchanged, and must pass. Its size is printed by
  a one-off build (`pnpm --filter @cluesmith/codev-web exec vite build -c vite.pane.config.ts`),
  before and after.

### Phase 4: End to end on a scratch Tower whose Machine Manager is the scripted stand-in

**Dependencies**: Phases 1–3

#### Objective

Prove the person's path on a real Tower, the scenarios derived from what a person does:

- open the landing page;
- flip the pane to the conversation;
- read it;
- type a line;
- stop a long reply;
- turn the setting off and on;
- check isolation;
- take the screenshots.

This uses a scratch Tower only: never port 4100, and never the live Machine Manager.

#### Files to Create / Modify

- `packages/codev/playwright.machine-conversation.config.ts` (new):
  - one fresh Tower on `TOWER_TEST_PORT`, refused if it is 4100;
  - its own agent-farm, socket and home directories under a short run root, through
    `peers-isolation.ts`'s `peersDirs` and `checkPeersDir`, as the conversation config does;
  - `CODEV_AGENT_FARM_DIR` and `SHELLPER_SOCKET_DIR` set to those, `HOME` the scratch home,
    `CLAUDE_CONFIG_DIR` empty (so Claude home is the scratch home's), and `CODEV_TOWER_KEY` empty;
  - `CODEV_TOWER_MACHINE_MANAGER` empty and `CODEV_TOWER_MACHINE_MANAGER_COMMAND` set to the
    stand-in wrapper below;
  - `CODEV_CLAUDE_BIN` set to the conversation suite's claude check, which answers `--version` and
    `auth status` as signed in, so Tower's sign-in gate starts the Machine Manager without running
    any real Claude Code;
  - no IDE: the IDE is started only by `/api/ide`, which no test calls;
  - the teardown ends this run's shellpers and removes exactly its run folder, reusing
    `conversation-teardown.ts`'s pattern with its own run root.
- `packages/codev/src/agent-farm/__tests__/e2e/machine-conversation-tower.ts` (new):
  - the run's paths;
  - the stand-in wrapper `claude`: a script in the run folder that exports
    `CODEV_CLAUDE_STAND_IN=scripted` and `CLAUDE_CONFIG_DIR=<scratch home>/.claude`, then execs
    `node tsx claude-stand-in-scripted.ts "$@"`, as `scratch-claude-tower.mts` writes its wrapper.
    The command contains no whitespace (Tower splits the command on whitespace).
  - a workspace with an architect running the conversation suite's echo stub named `claude`, for
    the isolation checks.
- `packages/codev/src/agent-farm/__tests__/e2e/spec-2245-machine-conversation.test.ts` (new): the
  scenarios below, on desktop (1440×900) and phone (390×844) viewports.
- `packages/codev/src/agent-farm/__tests__/e2e/claude-stand-in-scripted.ts`: its identity log line
  also records whether `CODEV_MACHINE_MANAGER` is set, so the run shows its reports named the
  Machine Manager.
- `packages/codev/playwright.config.ts`: export `MACHINE_CONVERSATION_SUITE = ['**/spec-2245-*.test.ts']`
  and add it to the default config's `testIgnore`, as the other own-config suites are.
- `.github/workflows/dashboard-e2e.yml`: a step after the conversation step that runs the new config
  on `TOWER_TEST_PORT=14106`, with the same `if:` guard and `--retries 3`.

#### Deliverables

- [ ] The config, the helper, the suite, the stand-in log line, the suite registration and the CI
  step.
- [ ] Screenshots: the pane at phone and desktop width, terminal and conversation (four images),
  written to an evidence directory the suite names by `MACHINE_CONVERSATION_EVIDENCE` and
  attached to the PR.
- [ ] The architect is sent the phone and desktop screenshots when the pane first works, before the
  PR.

#### Acceptance Criteria

- [ ] SC1–SC4, SC6 and SC11–SC13 pass on the scratch Tower, in Chromium, at both widths.
- [ ] SC9 is shown at unit level: phase 2's stream test with an empty machine store sends
  `state { activity: null }`, and the view's existing state-line test shows "State not known yet" for
  it. A pre-install Machine Manager cannot be made without an older Tower, which this suite does not
  install.
- [ ] No request reaches port 4100, and no real harness runs. The suite refuses to start otherwise,
  as the conversation config does.

#### Test Plan

`spec-2245-machine-conversation.test.ts`, each at both widths unless noted:

1. **Control and view (SC1):**
   - the setting is turned on through `PUT /api/conversation-view/setting`;
   - the landing page is opened;
   - the pane's terminal shows the stand-in;
   - the Conversation control is visible at the terminal's top right;
   - a click shows the view with the stand-in's first recorded prompt;
   - a second click shows the terminal.
2. **A line (SC2):** type "Reply with only the word ready." in the box and press Send.
   - the line is answered `written` (the page's sent-line state);
   - the stand-in's record gains the prompt;
   - the view shows the reply "ready".
3. **Stop (SC3):**
   - send "Write about 400 words about lighthouses.", a long reply drawn a row every 350 ms;
   - the state line turns to working, from the reporter's `turn-started`, which proves the
     reporter's `machine-manager` identity end to end;
   - Stop becomes enabled; pressing it stops the reply on screen (the stand-in's interrupt row);
   - the state line leaves working within the interrupt watch's 5 s.
4. **Setting off (SC4):**
   - turn the setting off by `PUT`: the pane shows its terminal, and the control is still shown;
   - a click turns the setting on (`GET` reads `on`) and shows the conversation.
5. **Isolation (SC6, desktop only; HTTP and sockets of the test's own):**
   - the workspace's `api/conversation/<Machine Manager id>/stream` answers 404;
   - the root `api/conversation/<architect id>/entries?before=…` answers 404;
   - over the workspace terminal route, a line to the Machine Manager is `rejected`;
   - over the root terminal route, a line to the architect is `rejected`, and the same line over
     the workspace route is not `rejected`, which shows that scope is the reason.
6. **Toast (SC11, desktop):**
   - with the landing page open, turn the setting off and on from a workspace page's request;
   - no `.toast` element appears, and the pane's control follows each change;
   - a screenshot before the fix (taken from `main`'s build, once, by hand, for the PR) and after.
7. **Screenshots (SC13):** the pane at 390×844 and 1440×900, terminal and conversation, written to
   the evidence directory.

Run locally with `TOWER_TEST_PORT=<free, not 4100> npx playwright test --config playwright.machine-conversation.config.ts`
after `pnpm build`, in the background.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| A machine-scope piece is handed a workspace store, or the reverse | Low | High | Each machine piece is made in one place (`conversation/tower.ts`, `machine-scope.ts`) from machine inputs only. Phase 1 and phase 2 tests listen on the workspace singleton and assert silence. |
| The scripted stand-in does not take the Machine Manager's launch flags (`--session-id`, its role injection, `--settings`) | Medium | Medium | It parses `--settings` and ignores what it does not know, as it does for architects launched by Tower. Phase 4's first scenario fails fast with the stand-in's log if not. A fix would go into the stand-in (test code), not Tower. |
| `import(` survives in the IIFE pane bundle, which its test forbids | Low | Medium | Vite inlines dynamic imports for an IIFE library build. The paneBundle test is the check. If it fails, the pane imports the view statically (`AgentPane` gains no change; the pane bundle simply has it). |
| Bundle size growth | Certain | Low | Measured before and after, and reported in the PR. |
| Timing on the scratch Tower (Stop during a reply) is flaky | Medium | Low | The reply is long (about 400 words at a row per 350 ms). Assertions wait on states, not fixed sleeps, and CI runs `--retries 3` as every real-Tower suite does. |
| A merge conflict with Spec 2225's PR on the Machine page | Medium | Low | The pane change stays in `MachineManagerPane.tsx`, `paneApi.tsx` and one helper in `tower.html`. Merge `main` after #2232 lands. |

## Documentation Updates

- `codev/resources/arch.md`, in the review phase:
  - the conversation view's machine scope (root route pair, connection scope of the line channel);
  - the third lifecycle identity kind and the machine-scope store, with its readers and non-readers;
  - the existing lifecycle-reporter paragraph names three identities, not two.
- `codev/resources/arch-critical.md`'s state-store fact (agent state is Tower-memory only) is
  checked for whether the machine-scope instance needs a word there. Probably not, since the fact
  is about memory versus `global.db`.
- No skeleton files change: no protocol, role or template names these. Confirmed by grep for
  `AgentLaunchIdentity`, `agent-lifecycle` and `CODEV_ARCHITECT_WORKSPACE` in `codev-skeleton/`,
  which found none.
