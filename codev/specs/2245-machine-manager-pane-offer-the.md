# Specification: Machine Manager pane: offer the conversation view (and its typing box) as agent tabs do

## Problem Statement

The Machine Manager (Spec 2041) is the one agent of a machine. Its pane, on Tower's landing page,
shows only its terminal. An architect's or builder's tab has a **Conversation** control (Spec 2136,
Issue #2226) that turns the tab to a readable view of the agent's conversation, and since Spec 2141
a box to type into and a Stop button. The owner asked for the same on the Machine Manager's pane.

It matters most on a phone. The Machine Manager is the agent a person reaches from anywhere through
Codev Cloud. A raw terminal is the hardest way to read a long reply or to type a line there.

## Current State

- **The pane.** `MachineManagerPane` (apps/web, built as the landing page's own script) shows a
  header (title, a status line, Start while the Machine Manager is not running, an error line) and
  a body. While the Machine Manager has a terminal, the body is a bare `Terminal`, with
  `allowImagePaste={false}`, connected by the root route `ws/terminal/<id>`. It reads the Machine
  Manager's state from the page's status poll and opens no event stream of its own.
- **Agent tabs.** An architect's or builder's tab renders through `AgentPane`: the terminal, a
  Conversation control at the top right of the terminal's controls (shown for a Claude Code agent,
  whatever the setting; with the setting off a click turns it on first, Issue #2226), and the view
  laid over the terminal when the tab is turned. The view reads
  `api/conversation/{terminalId}/stream` and `…/entries` relative to the page. Its box sends `line`
  and `key` frames on the terminal's own connection (Spec 2141).
- **The conversation server is workspace-only.** The two conversation routes exist only under a
  workspace's base. They find the agent by `lookup(workspacePath, terminalId)` in Tower's workspace
  terminal registry. The Machine Manager's terminal is deliberately kept out of that registry
  (Spec 2041: its keys are listed as workspaces). From the landing page, the view's relative URL
  lands on the root `/api/conversation/…`, which does not exist (404).
- **The line channel finds Claude Code by workspace.** `isClaudeCodeTerminal` uses
  `agentOfTerminal`, which looks through workspaces only. A line or key to the Machine Manager's
  terminal is `rejected`. The channel does not look at which route the connection came by (Spec
  2141, detail 6).
- **The Machine Manager reports no turn state.** Tower serves an agent's working, needs-input or
  idle state from its harness's lifecycle reports (Spec 1595). Reports are keyed in the in-memory
  agent-state store by (workspace, agent id). The view's state line, its **Stop** button (enabled
  only while the agent is `working`), its live card (marked at `turn-started`), its "not taken yet"
  check and its following of a new session after `/clear` all read that store. The Machine
  Manager's launch carries no reporter, and the report's identity type has no kind for it
  (`builder` or `architect` only). So even if the view were offered today, its Stop would never
  enable.
- **A small fault on the landing page.** The page shows every event on its stream as a toast and a
  browser notification, except `connected` and `overview-changed`. A change of the conversation-view
  setting is broadcast as `conversation-view-setting`, with a JSON body. By reading the page's code,
  the page shows it as the toast "Conversation view: {"conversationView":"on"}".

## Desired State

- The Machine Manager's pane renders its terminal through `AgentPane`, the component agent tabs
  use. While the Machine Manager runs Claude Code, it has the same Conversation control in the same
  place, the same view and the same box with Send and Stop. The view hands back to the terminal in
  the same ways. The terminal stays the default. The owner's one setting governs the pane, as it
  governs every tab. The header (title, status, Start, error) keeps its place and meaning. Nothing
  else is added to the landing page.
- Tower serves the Machine Manager's conversation on two root routes with the same shape as the
  workspace ones. Each serves the Machine Manager's terminal and nothing else. A workspace's routes
  never serve the Machine Manager. The line channel takes lines for the Machine Manager only on a
  connection that came by the root route, and takes no lines for a workspace agent there.
- The Machine Manager reports its lifecycle as architects do, under a new identity kind,
  `machine-manager`. The reports go into a **separate machine-scope in-memory store**. Only the
  Machine Manager's own conversation reads that store (its stream, its live cards, its interrupt
  watch). Nothing that lists, counts or broadcasts workspace agents sees it. With the reports, Stop
  enables while it works, the live card shows a reply as it streams, and the view follows a
  `/clear`.
- The landing page hands the setting's broadcast to the pane and does nothing else with it: no
  toast, no browser notification and no status refresh, since nothing in the status changed. The
  pane's control updates at once.

## Success Criteria

- [ ] SC1. With the setting on and the Machine Manager on Claude Code (the scripted stand-in on a
  scratch Tower), its pane shows the Conversation control at the top right of its terminal. A click
  shows the Machine Manager's conversation, read from its session record. A second click shows its
  terminal again.
- [ ] SC2. A line typed in the view's box reaches the Machine Manager's terminal. Tower answers
  `written`, and the stand-in shows it took the line.
- [ ] SC3. While the Machine Manager is in a turn (reported by its own reporter as `turn-started`),
  the state line says it is working and Stop is enabled. Pressing Stop writes Esc to its terminal,
  and the state leaves `working` (by its next report, or by Tower's interrupt watch on the
  machine-scope store).
- [ ] SC4. With the setting off, the control is shown on the Machine Manager's pane (Claude Code).
  A click turns the setting on and shows the conversation, as an agent tab does (Issue #2226).
  Turning the setting off from any page turns the pane back to its terminal.
- [ ] SC5. With the Machine Manager on another harness, the pane has no control. The root routes
  answer that it is not Claude Code, and a line or key sent to its terminal is `rejected` with
  nothing written.
- [ ] SC6. Isolation, both ways:
  - a workspace's `api/conversation/<Machine Manager terminal>/stream|entries` answers 404;
  - the root route with a workspace agent's terminal id answers 404;
  - on a connection by a workspace's terminal route, a `line` or `key` to the Machine Manager's
    terminal is `rejected`;
  - on a connection by the root terminal route, a `line` or `key` to a workspace agent's terminal is
    `rejected`.

  Nothing is written in any of the four.
- [ ] SC7. The machine-scope store is invisible to workspace readers. A Machine Manager lifecycle
  report changes nothing in the workspace agent-state store. It raises no `overview-changed`
  broadcast. It adds nothing to `/api/overview`, `/api/machine/agents` or any workspace's
  `/api/state`. The liveness sweep never reads or drops it. Each is checked by a unit test.
- [ ] SC8. Every launch of the Machine Manager carries the lifecycle reporter for a harness that has
  one (Claude Code). That covers a fresh start, a resume, the crash-loop fallback, the fresh rerun
  after a clean exit, and the restart options built when Tower reconnects it. Its reporter names it
  `{ kind: 'machine-manager' }` and nothing else. Unit tests cover both.
- [ ] SC9. A Machine Manager started before this version (reconnected, with no reporter) still gets
  the control, the view and the box. Its state line says "State not known yet" and Stop is disabled,
  never a false "Idle" or "Working". Once it is restarted, its reports arrive and Stop works.
- [ ] SC10. Defaults and least UI: the pane opens on its terminal unless this device last turned it
  to the conversation (remembered per device under the tab key `machine-manager`). The header's
  status line and Start are unchanged. Its terminal still refuses image paste. No new setting exists.
  The landing page gains nothing but the control.
- [ ] SC11. Changing the setting from any page shows no toast or browser notification on the landing
  page, and the pane's control reflects the new value without a reload. A page test covers this, and
  the PR shows before and after.
- [ ] SC12. A shell on the machine (Spec 2225's) gets no control, and the root routes and the line
  channel refuse its terminal as they refuse any terminal that is not the Machine Manager's.
- [ ] SC13. Screenshots of the pane at phone width and desktop width, showing the terminal and the
  conversation, are attached to the PR.
- [ ] SC14. Existing suites pass: Spec 2136 and Spec 2141 (unit and page), Spec 2041's pane and
  landing-page tests, and the pane stylesheet check (no class the Tower page uses). Any test this
  work has to change is named in the PR, with the reason.
- [ ] SC15. The setting's first value on the landing page: the pane reads the setting once when it
  mounts, with a plain `GET api/conversation-view/setting` at the root. The control appears once
  that read answers. If the read fails, the control is shown in its unreadable state with "try
  again", as on an agent tab, never hidden without a word. The pane reads the setting again when
  the landing page's own event stream comes back after being down, since a change may have been
  missed meanwhile.
- [ ] SC16. Restarts do not mix runs. A lifecycle report from a previous run of the Machine Manager
  never sets the state of the run after it, however late it arrives. A `/clear` within one run (a
  new Claude Code session id) is followed. A unit test covers both.

## Constraints

### Baked decisions (from the issue, verbatim)

1. **The same control, not a second one.** The Machine Manager's pane gets the same Conversation view button, the same view and the same typing box as an agent tab, by rendering through the same component (`AgentPane`), not a copy. Today `apps/web/src/pane/MachineManagerPane.tsx` renders `Terminal` directly.
2. **Defaults stay.** The terminal is the default, as for agent tabs. The owner's one conversation-view setting governs this pane too; no new setting. The button is offered only when the Machine Manager runs Claude Code, as for agent tabs. The view hands back to the terminal the same way.
3. **Machine scope is its own case on the server.** The conversation server finds an agent by workspace path today (`packages/codev/src/agent-farm/servers/conversation/`). The Machine Manager belongs to no workspace (machine scope, Spec 2041). Serve its conversation and its line channel by branching on machine scope explicitly; never treat the absent workspace as a workspace, and never let a workspace's page reach the Machine Manager's conversation or the reverse.
4. **Shells get nothing.** A shell opened on the machine is a shell: no button.
5. **Least UI.** One button in the pane's existing header or toolbar; nothing else added to the landing page. The pane's existing start / stop controls keep their place and meaning.

### The architect's rulings for this work (2026-12-12)

- The Machine Manager gets the lifecycle reporter under a new `machine-manager` identity kind. Its
  state is held in a separate machine-scope in-memory store that only its own conversation reads.
  There is no database change, and one root route pair (`stream` and `entries`) with the same shape
  as a workspace's serves only the Machine Manager's terminal. Nothing that lists, counts or
  broadcasts workspace agents may see that store.
- The control shows with the setting off, and a click turns the setting on, as agent tabs do since
  Issue #2226. (The issue's test line saying otherwise was corrected by the architect.)
- The raw-JSON toast is fixed in place, with a test or a before/after screenshot.
- Testing never touches the live Tower (port 4100) or the live Machine Manager. A scratch Tower has
  `CODEV_AGENT_FARM_DIR` and `SHELLPER_SOCKET_DIR` in a scratch folder, its own port, and no IDE. Its
  Machine Manager runs the scripted stand-in (`CODEV_TOWER_MACHINE_MANAGER_COMMAND`). No real Claude
  Code, codex or agy is a test subject, and no installs or downloads are made.

### Technical constraints

- Machine scope is never a workspace (arch-critical: a NULL workspace is machine scope, which
  readers must branch on). Concretely:
  - no machine-scope entry in the workspace agent-state store;
  - no entry for the Machine Manager in Tower's workspace terminal registry;
  - no machine value is passed to a workspace path normaliser, a workspace reader, a workspace
    broadcast or a served payload.

  The machine-scope instances (below) key the Machine Manager by a fixed internal key: both parts
  are `machine-manager`, which is not a path. That key lives only inside those instances. The
  mailbox's own convention for machine scope, a mail scope of `null` with the agent kind
  `machine-manager` (`agentKindOf`, `resolveProfileForSession`), is used as it is to identify the
  Machine Manager's harness. That convention is the mailbox's, not the workspace registry's.
- The agent-state store stays memory-only (Spec 1595 owner ruling). The machine-scope store is too.
- `afx send` and the message writers are untouched. A line from the view is typing, not a message
  (Spec 2141), and keeps Spec 2141's lock, settled reading and framing.
- The pane bundle stays one self-contained IIFE script and one stylesheet (Spec 2041). It has no
  `eval`, `new Function` or `data:` fonts, for Codev Cloud's CSP, and none of its stylesheet classes
  is one the Tower page uses.
- Every pane URL stays relative to the page's directory, so it works at `/`, at `/index.html` and
  under Codev Cloud's `/t/<tower>/`.
- `api/agent-lifecycle` stays local only (blocked at the tunnel).
- The pane opens no `api/events` stream of its own (Spec 2041). The setting's broadcast reaches it
  through the landing page's one stream, handed over by the page. The conversation stream
  (`api/conversation/…/stream`) is the view's own, opened only while the view is shown or
  lingering, exactly as on an agent tab. It is not an event stream of the pane's.

## Assumptions

- The scripted stand-in (`claude-stand-in-scripted.ts`) writes a session record and runs the hooks of
  the `--settings` file Tower passes. So once the Machine Manager's launch carries the reporter, the
  stand-in's reports name the Machine Manager by its environment, as they name an architect today.
- The Machine Manager's terminal environment carries `CODEV_MACHINE_MANAGER=1`. No other terminal
  does, because `sanitizeAgentEnv` strips it everywhere else. It carries neither
  `CODEV_BUILDER_WORKTREE` nor `CODEV_ARCHITECT_WORKSPACE`/`CODEV_ARCHITECT_NAME`.
- The Machine Manager's session record is where Claude Code's resume looks for its working
  directory (its home). The reporter also gives the record's path, and both are checked as Spec 2136
  R3.1 checks any record.
- Spec 2225's PR (a shell on the machine) is open and changes the Machine page. This work merges
  `main` once that lands and keeps the overlap small. Its shell renders as a bare `Terminal`.

## Solution Approaches

### Approach 1: lifecycle reporter + machine-scope store + root routes (recommended; approved)

- **Report:** add `{ kind: 'machine-manager' }` to `AgentLaunchIdentity` (no other keys). The
  reporter script names it when `CODEV_MACHINE_MANAGER` is exactly `1` and neither the builder nor
  the architect identity is set. Every Machine Manager launch carries the reporter injection, as an
  architect's does.
- **Ingest:** `POST /api/agent-lifecycle` branches on the kind. A `machine-manager` report is
  applied to the machine-scope store, and only while this Tower has a live Machine Manager. Otherwise
  it answers 404 `UNKNOWN_AGENT`, as for any agent Tower does not know.
- **Machine-scope instances, not a mixed store.** Spec 2136 and 2141's server pieces are reused
  as classes, each made a second time for machine scope and given only machine-scope things:
  - an agent-state store instance holding at most the Machine Manager, under the fixed internal
    key;
  - a conversation stream set and an entries handler, whose agent lookup finds only the live
    Machine Manager;
  - a live-card tracker;
  - an interrupt watch.

  No workspace reader is handed any of them. The workspace singletons are never handed the
  Machine Manager. Only the machine-scope stream and the machine-scope live cards hear the
  machine-scope store's events.
- **Runs do not mix.** The machine-scope store is emptied whenever the Machine Manager stops,
  starts, restarts, or its harness is relaunched by its shellper. Each such launch has a start
  time. A Machine Manager reconnected by a starting Tower counts its start as the reconnect. A
  report is applied only when its hook time (`at`) is not before the current run's start. So a
  late report from a run that has ended cannot refill the store. A `/clear` within the run (a new
  Claude Code session id with a newer hook time) supersedes as the store's ordering already allows.
- **Conversation:** the machine-scope lookup resolves the live Machine Manager's terminal to an
  agent:
  - kind `machine-manager`, id `machine-manager`;
  - its harness by the mailbox's identification of its session (scope `null`, kind
    `machine-manager`);
  - the directory its terminal started in;
  - its launch session from the `machine_manager` record.

  The stream and entries logic serve it unchanged behind two root routes. The hello's `agent` is
  `{ kind: 'machine-manager', id: 'machine-manager' }`, so the wire's `ConversationAgent.kind`
  gains that value.
- **Line channel:** a connection's scope is the route it came by, passed explicitly by the upgrade
  handler that matched the route. Workspace scope is the default when none is passed, so existing
  callers and tests behave as today. On the root route (machine scope), lines and keys are taken
  only for the live Machine Manager's terminal when it is Claude Code. On a workspace's route, the
  Spec 2141 rule holds, and the Machine Manager is never one of those agents.
- **Interrupts:** every Esc or Ctrl+C that Tower hears goes through its one entry point
  (`interruptWritten`): the Stop key, a lone key on any terminal connection, `afx interrupt`. It is
  routed by the terminal. The live Machine Manager's terminal arms the machine-scope watch. Any
  other terminal arms the workspace watch, as today.
- **Page:**
  - `MachineManagerPane` renders its terminal through `AgentPane`, with tab id
    `machine-manager`, the terminal id and harness from the Machine Manager's state, and pane
    `left`. The pane bundle holds only this one feed, so the pane id names a slot and nothing more.
  - `AgentPane` gains a pass-through for the terminal's `allowImagePaste`, used only when set, so
    agent tabs get exactly the props they get today.
  - The pane keeps a setting store of its own. It reads the setting once at mount (SC15), takes
    the broadcasts the landing page hands it, and reads again when the landing page says its stream
    came back after being down.

Pros: the same view and box with full turn state; isolation is enforced by mechanism at each
surface; no database change; a single new route pair. Cons: touches the lifecycle wire type, the
reporter script and the Machine Manager's launch, beyond the conversation server. Risk: medium-low;
each piece follows an existing pattern (the architect's reporter, the workspace store, the workspace
routes).

### Approach 2: view and box without turn state

Add only the root routes, the machine branch in the lookup, and the line-channel branch, with no
reporter. Pros: smallest change. Cons: Stop never enables, and there is no live card and no
following of `/clear`. That fails the issue's "Stop works" and gives a lesser view than agent tabs,
against baked decision 1. Rejected.

### Approach 3: read the Machine Manager's turn from its screen

Serve `working` from the render gate's reading of "esc to interrupt" on the Machine Manager's
screen. Pros: no reporter change. Cons: Spec 1595 replaced screen inference with harness reports
because a screen is not proof (Spec 2141's interrupt watch says the same). It would be a second,
weaker source of a state that agent tabs read from reports. Rejected.

### Approach 4: the Machine Manager in the workspace store under a machine key

Key it in the existing store with a value that is not a workspace path. Pros: one store. Cons: it
treats the absent workspace as a workspace, against baked decision 3. Every reader would need an
exclusion: the liveness sweep would drop it on each sweep, and the broadcast would announce a bogus
workspace. Rejected (and ruled out by the architect).

Approach 1's fixed internal key is not this. It lives only in instances that no workspace reader
is ever handed, so no reader has to exclude it. Approach 4's would sit among the workspace agents
for every reader to step around.

A store class with no key at all in its interface (a wrapper written for machine scope alone) was
also weighed. It would mean a second copy of the store's ordering, or a wrapper and a second set of
event shapes for the stream and live cards to learn. Reusing the classes as they are, in instances
of their own, is the smaller change, and it is the one the architect asked for ("reuse Spec 2141's
server pieces").

## Open Questions

### Critical (blocks progress)

- None open. The scope (reporter + separate store + root routes) and the control with the setting
  off were settled by the architect on 2026-12-12.

### Important (shapes design)

- **A Machine Manager started before this version.** Decided: it is offered the view and box
  without turn state, not hidden. Tower cannot tell a pre-install Machine Manager from one that has
  not reported yet since a Tower restart: the saved row keeps only the command's name, not its
  arguments. Hiding the control would hide it after every Tower restart until the next report.
  That is wrong in the common case, and the person would not know why. Shown, the view claims
  nothing false: the state line says "State not known yet", as for any agent after a Tower restart,
  and Stop is disabled. The box works and the conversation reads from the record. A restart
  (`afx manager restart`, or Stop then Start) gives it the reporter. So does a crash relaunch,
  because the restart options Tower builds at reconnect carry it.

### Nice-to-know

- The Machine Manager's served state (`/api/machine-manager`'s `harness`) is the configured harness
  name, while Tower's routes decide by the mailbox's identification of the live session, as agent
  tabs do. They agree for Claude Code. If they ever disagree, the page offers the control, Tower
  answers "not Claude Code", and the view hands back to the terminal ("not available for this agent
  now"), as it does for an agent tab.

## Test Scenarios

**Unit (vitest)**

1. Agent directory: the live Machine Manager's terminal resolves in machine scope with kind
   `machine-manager`. A workspace lookup of its id is not found. A machine lookup of a workspace
   agent's id, of a shell, or of an exited Machine Manager terminal is not found.
2. Root conversation routes: the setting off gives `403 SETTING_OFF` (entries) and `hello` with
   `setting-off` (stream). A non-Machine-Manager terminal gives 404. A non-Claude harness gives
   `NOT_CLAUDE_CODE` / `not-claude-code`. A bad id gives 400. A non-GET gives 405. The happy path
   serves entries from a fixture record.
3. Line channel scope, all four combinations of SC6, plus the Machine Manager on Claude Code over the
   root route (taken) and on another harness (rejected).
4. Lifecycle route: a `machine-manager` identity parses, and extra keys are refused. With a live
   Machine Manager it is applied to the machine-scope store, and the workspace store is unchanged.
   With none, it answers 404 `UNKNOWN_AGENT`.
5. Store isolation (SC7): a machine-scope report raises no workspace `AGENT_STATE_CHANGED`. The
   liveness sweep's `store.agents()` never includes it. `serveAgentState`, the overview, the machine
   agents and a workspace's `/api/state` are unchanged by it.
6. Reporter script: with `CODEV_MACHINE_MANAGER=1` alone it posts `{ kind: 'machine-manager' }`. With
   another value it posts nothing. A builder or architect identity still wins.
7. Machine Manager launches (SC8): the fresh, resume, crash-loop-fallback and fresh-rerun arguments,
   and the reconnect restart options, include the reporter's `--settings` for Claude Code and not
   for a harness without one.
8. Runs (SC16): the machine-scope store is emptied on stop, start, restart and harness relaunch. A
   report whose `at` is before the current run's start is ignored, even after the store was
   emptied. A new session id with a newer `at` in the same run is followed.
9. Pane (React tests): the control appears for `harness: 'claude'` and not for others, and not while
   there is no terminal. `allowImagePaste` stays false. The header's Start is unchanged. The setting
   is read once at mount. A failed read shows the unreadable control with "try again". A broadcast
   handed over by the page updates the control, and a stream-back-after-gap hand-over reads again.
10. Interrupt routing: an Esc to the Machine Manager's terminal arms the machine-scope watch and
    not the workspace one. An Esc to an architect's arms the workspace watch only.
11. The upgrade handler passes machine scope for `/ws/terminal/:id` and workspace scope for
    `/workspace/:p/ws/terminal/:id`. A connection made without a scope (the existing
    `tower-websocket-line` tests) behaves as before.
12. Landing page (its existing page test of `handleTowerEvent`): a `conversation-view-setting`
    event shows no toast, raises no notification, does not refresh, and is handed to the pane.

**Page tests through a real scratch Tower (Playwright), Machine Manager = scripted stand-in**

13. SC1–SC4 on desktop and phone widths: the control, the view showing the stand-in's record, a line
    reaching it, Stop during a turn, the setting off then a click turning it on. The stand-in runs
    the reporter's hooks from the `--settings` Tower gives the Machine Manager. Its log records
    which identity variables were set, so the run shows the report named the Machine Manager.
14. SC5: covered at the unit level (the pane's React test and the root routes' tests), not by a
    second Tower. A Machine Manager on another real harness would need that harness's sign-in check
    on the scratch Tower, which this work does not stub.
15. SC6 through the real Tower: the workspace route with the Machine Manager's id gives 404, the
    root route with an architect's id gives 404, and the line channel scope (sockets of the test's
    own).
16. SC11: turn the setting from a workspace page. The landing page shows no toast, and the pane's
    control follows.
17. Screenshots (SC13) at phone and desktop widths, terminal and conversation.

**Non-functional**

- The pane bundle still builds as one IIFE and one stylesheet, and the stylesheet class check
  passes.
- No request to port 4100 and no real harness in any test.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| A machine-scope entry leaks into a workspace reader | Low | High | A separate store instance that no workspace reader is given. The readers checked: the `overview-changed` broadcast (tower-server), the liveness sweep (`liveness.ts`), the served attention state (`serve.ts` → `live-agents.ts` → `/api/overview`, `/api/machine/agents`, workspace `/api/state`, peer reads), and the workspace conversation routes. A unit test for each (SC7). |
| The line channel's new scope rule refuses a client that sent lines to a workspace agent over the root route | Low | Medium | In-tree clients: dashboards and VS Code use the workspace route. The landing page uses the root route only for the Machine Manager. Spec 2141's real-Tower suite sends only lines it expects `rejected` on the root route. Raw keystrokes on any terminal connection are unchanged. |
| The pane bundle grows by the conversation view (no code splitting in an IIFE) | High | Low | Accepted. It loads once with the landing page. Size reported in the PR. |
| Pane stylesheet classes collide with the Tower page | Medium | Medium | The existing class check runs on the built stylesheet. View classes are `cv-*` and `agent-pane*`, which the Tower page does not use. |
| A pre-install Machine Manager shows no turn state | Certain at upgrade | Low | Said plainly ("State not known yet", Stop disabled). A restart or crash relaunch gives it the reporter. |
| Merge overlap with Spec 2225's PR on the Machine page | Medium | Low | Keep the pane change to `MachineManagerPane` and the page's event hand-off, and merge `main` after it lands. |
| A report spoofed by a local process as the Machine Manager | Low | Low | The same trust as an architect's report: local only, behind Tower's key, tunnel-blocked. It moves only the view's state line and Stop. |
| A late report from an ended run sets the new run's state | Low | Medium | The store is emptied at every launch, and reports with a hook time before the current run's start are ignored (SC16). |
| The setting never reaches the pane, so the control stays hidden | Low | High | A plain read at mount. A failed read shows the unreadable control, never nothing. A re-read when the page's stream comes back (SC15). |

## References

- Spec 2041: Machine Manager, machine scope (`codev/specs/2041-site-manager-a-machine-scope-a.md`)
- Spec 2136: the conversation view (`codev/specs/2136-a-conversation-view-for-agent-.md`)
- Spec 2141: typing and Stop from the view (`codev/specs/2141-conversation-view-step-2-type-.md`)
- Spec 1595: agent attention states and the lifecycle reporter
- Spec 2202: one terminal opened in two windows (sizes)
- Issue #2226: the Conversation control on each Claude Code tab
- Spec 2225 / PR #2232: a shell on the machine
