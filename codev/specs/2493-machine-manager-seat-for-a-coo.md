# Specification: Machine Manager seat for a coordinating agent

Issue #2493. The issue's body was corrected the same day by the owner's comment (2026-12-19), which
sets the scope this spec follows: part 1 of the body (an owner's own role text) largely exists
already, and part 2 (the coordinator's reach) is mostly delivered by #2105. What is left is four
items, the last optional "only if cheap".

## Problem Statement

An owner wants the account's coordinating agent to live in one Tower's Machine Manager seat, so it
keeps everything the seat has (the Attention-change feed, `afx notify`, Tower's fall-back messages,
the `manager` address) instead of running a second agent beside it. Four things stand in the way:

1. **A page elsewhere cannot frame the seat on its conversation.** A workspace tab opens as a
   single, chrome-free conversation with its typing box by address (`?fullscreen=1&tab=…&view=conversation`,
   Issue #2354). The Machine Manager's page reads only `?pane=manager`: there is no address that
   opens it without the Tower page's header, the pane switch and the shell strip, and none that
   opens it on its conversation.
2. **No read says whether the Manager is working.** The machine read (`GET /api/machine`, and the
   peer `machine` read another Tower or the coordinator makes) gives the Manager's lifecycle state
   (`running`, `stopped`, …) only. Its served agent state (working, idle, needs input, when it was
   last active), which Tower already judges for it (Spec 2245), is served nowhere a reader can ask.
3. **The coordinator's reach from the Manager's seat is unconfirmed.** #2105 let the Manager send to
   architects and Managers on other Towers, and the receiving side admits a request by the sending
   *Tower's* verified statement, so on the coordinator's Tower the Manager should already send with
   the coordinator's reach. No test shows it.
4. **An owner's role text replaces the shipped role.** `~/.codev/roles/machine-manager.md`, when
   present, replaces the shipped Machine Manager role. An owner who adds coordinator duties that way
   stops receiving the shipped duties as Codev updates them.

## Current State

- **The Manager's page.** `packages/codev/templates/tower.html` reads `?pane=` (`manager`, `both`,
  else the tabs) into the frame's `data-pane`. With `manager` the page shows its header, the frame
  and the Machine Manager column; the pane bundle (`apps/web/src/pane/`) renders `MachinePane`
  (Spec 2225: a strip with the Manager and any machine shells, the chosen one remembered per browser)
  and, for the Manager, `MachineManagerPane` (its header line with state, Start when offered, notes)
  over `AgentPane` (tab id `machine-manager`), which offers the conversation view where the setting
  allows (Spec 2245). `fullscreen` and `view` are not read on this page.
- **A workspace's fullscreen page** (`apps/web/src/components/App.tsx`): `fullscreen=1` shows one tab,
  no tab bar or header; `view=conversation`, read only with `fullscreen=1`, is passed to `AgentPane`
  as `opensOn` (never written to what is remembered; where the conversation view is not offered the
  tab shows its terminal, and opens on the conversation once it is).
- **The machine read.** `buildMachineStatus` (`servers/machine-status.ts`) serves `machineManager:
  MachineManagerState` (state, harness, reason, readiness, address, since, terminalId). The peer
  projection (`peer/reads.ts` `projectMachine`) keeps `{ state, since }` (`PeerMachineManager`).
  An asking Tower drops fields its rules do not list, so a field added there is safe for older readers.
- **The Manager's served state.** `judgeState({ kind: 'machine-manager', scope: null, … }, session)`
  (`servers/stuck.ts`) reads the machine-scope store (`agent-state/machine-scope.ts`) and gives a
  `ServedAgentState`; the Stuck items and the conversation view use it. No read returns it. Architects
  in the agents read carry `agentState` (local: `ServedAgentState`; peer: `PeerAgentState`, identifiers
  only) and the local one also `lastDataAt`.
- **The coordinator.** The receiver (`peer/receiver.ts`, check 3) considers the coordinator role's
  grants when the request's own verified statement names the sending Tower as the coordinator; the
  sending agent's kind plays no part beyond the sender's own rules (#2105: the Manager may send to
  `<workspace>:architect[:<name>]` and `manager` on another Tower). The two-Tower harness
  (`__tests__/helpers/two-towers.ts`, stand-in relay that can name a Tower as coordinator) ran #2105's
  scenarios; none sends from the Manager of a coordinator Tower to an architect.
- **The role.** `writeMachineManagerRole` (`servers/machine-manager.ts`) writes the role found by
  `findMachineManagerRolePath` (`~/.codev/roles/machine-manager.md`, else the package skeleton) into
  the Manager's home at every launch. `machineManager` in `~/.codev/config.json` has `enabled`,
  `workspacesDir`, `attentionChanges`, validated in `lib/config.ts`.

## Desired State

### 1. The Manager's conversation by address

On Tower's page, `?pane=manager&fullscreen=1` shows the Machine Manager alone, edge to edge:

- No page header, no pane switch, no tab column, no shell strip and no **+ Shell** button (in the
  strip or in the Manager's own line); always the Machine Manager, never a machine shell, whatever
  this browser last chose in the strip, and that remembered choice is not written.
- The Manager's own line stays (its state, Start where offered, a failed start's error, the
  sign-in note): a framed page whose Manager is stopped or failed must still say so and offer Start.
- The page does not mount the Machine view (its reads and polling) or this browser's notifications
  (Spec 2296: no browser notification, no corner message, and so nothing that calls
  `showTabsPane()` and turns the page into the tabs), and shows no toasts. The full Tower page, in
  another tab, keeps all of these. The status poll stays: the Manager's state comes from it.
- `view=conversation`, read only with `fullscreen=1` (as on a workspace's page), opens the Manager's
  terminal on the conversation view, through `AgentPane`'s `opensOn`, with exactly its rules: never
  remembered; where the view is not offered (setting off, a harness without one) the terminal shows,
  and the conversation opens once it is offered.
- Any other `view` value, or none, leaves the view remembered. `fullscreen=1` without `pane=manager`
  changes nothing on Tower's page. `?pane=manager` without `fullscreen=1` is unchanged.
- Relative URLs as today, so it works under Codev Cloud's `/t/<tower>/` prefix and in a frame.

### 2. The Manager's served state in the machine read

- `GET /api/machine` (and so `afx machine --json`): its `machineManager` becomes a type of its own,
  `MachineReadManager = MachineManagerState & { agentState: ServedAgentState | null; lastDataAt:
  string | null }` (`MachineStatus.machineManager` only). Judged by the same `judgeState` the Stuck
  items use, once per read, on the Manager's live PTY session (`getMachineManagerTerminalId()`,
  then the terminal manager's `getSession`). No terminal id, or an id whose session cannot be found:
  both `null`. `lastDataAt` is the session's `lastDataAt` as ISO, `null` when not finite.
- `/api/status` and `/api/machine-manager` do not carry these two fields (they are polled every few
  seconds, and judging records box readings). They do carry the additive `roleFile` of item 4.
- `afx machine` (text) prints the Manager's served state beside its lifecycle state when present
  (`Machine Manager  running · working since …`); `--json` passes the fields through.
- The peer `machine` read: `PeerMachineManager` gains `agentState` (`PeerAgentState | null`, by the
  same projection as an architect's, `agentStateOf`: state, since, needs-input identifiers, no text)
  and `activityAt` (the served state's `activityAt`, an ISO time or null: "last activity"). Both
  optional in the read rules (absent from an older Tower); an older asker drops them, as it drops any
  field it does not list. `roleFile`, `harness`, `reason` and `terminalId` are never in the peer read.
- The agents read (local and peer) stays workspace-only.

### 3. The coordinator's reach from the Manager's seat, confirmed

An end-to-end test on two built Towers and the stand-in relay (as #2105's): with the relay naming
Tower A as the coordinator and B at the coordinator's default, `afx send afx://<b>/<workspace>:architect
"…"` from A's Machine Manager is delivered on B, its row's sender roles `['coordinator']` and its
sender address `afx://<a>/manager`, as one from A's architect is delivered; after `afx peer
coordinator deny` on B, both are refused with the same reason. The same test reads B's machine
(`afx machine --tower <b> --json`) from A's Manager before the deny (the Manager's `agentState`
present) and after it (refused, as for an architect). If any of this fails, the fault is fixed here.

### 4. A role file added to the role (cheap, so in scope)

- `machineManager.roleFile` in `~/.codev/config.json`: an absolute path. At each launch the role
  written into the Manager's home is the role found today (the shipped role, or
  `~/.codev/roles/machine-manager.md` where that replaces it) with the file's text appended, exactly:
  the base role with trailing newlines trimmed, then `\n\n## The owner's addition\n\n`, then the
  file's text with trailing newlines trimmed, then one `\n`.
- Absent: the role is exactly as today, byte for byte.
- Present but not a non-empty string that `path.isAbsolute` accepts: the machine config is refused
  with `machineManager.roleFile in ~/.codev/config.json must be an absolute file path, got <value>`,
  as the section's other keys are.
- Named but unreadable (missing, a directory, no permission): a launch fails, every launch path
  alike (fresh start, resume, restart), and the Manager's state is `failed` with a reason naming the
  path and the error; no silent fall back to the role without it. `afx manager start` therefore
  fails naming the path. **Reconnect at Tower start** is not a launch: a Manager already running is
  kept (its conversation already holds its role, and stopping it for a file problem would lose more
  than it saves), and, as today for any error building its restart options, it is reconnected
  without an auto-restart, with a Tower log line that names the path; its next launch fails as above.
- **When the text reaches the harness.** The role is given to the harness when a conversation
  starts (a fresh start, `afx manager start --new-conversation`, a fallback to a new conversation).
  A resumed conversation keeps the role it started with, exactly as a shipped-role update does today;
  the file is still read and checked on a resume, so an unreadable file is never silent. The afx
  skill says this: after setting or changing the file, `afx manager restart --new-conversation`.
- `MachineManagerState` gains `roleFile?: string | null`: the configured path as read at this Tower
  session's latest launch attempt or reconnect, whether it succeeded or failed (so a failure for an
  unreadable file shows it); `null` when that attempt had no setting, and before any. It is kept
  across state changes until the next attempt. Additive on every read that
  carries the state; absent from an older Tower.
- `afx manager status` prints `Role file  <path> (added to the role)` when set.
- Docs: the afx skill's `afx manager` section, in all four copies (`.claude/skills/afx` and
  `.codex/skills/afx`, in the repo root and `codev-skeleton/`), and the Machine Manager role
  (`codev-skeleton/roles/machine-manager.md`; `codev/roles/` has no copy), say how to give the seat
  more role text (the setting, and the full override as before) and when it takes effect.

## Success Criteria

1. Test scenario 1 passes on a built Tower in a browser.
2. Test scenarios 2 to 4 pass as unit tests.
3. Test scenario 5 passes on two built Towers.
4. Build and unit tests pass; docs updated in all copies.

## Constraints

- Two trees: the role and the afx skill change in `codev-skeleton/` (shipped) and the repo root's
  copies; the shipped skill hashes regenerated.
- No change to who may send to `manager`, run `afx notify`, hold or unhold; `afx send manager` with
  the Manager off stays refused. Nothing widens on the receiving side; no new grant word.
- Codev Cloud's side is out of scope.
- The peer read stays identifiers and times only (Issue #2191): no text of the served state, and
  no host path.

## Assumptions

- The receiving Tower admits by the sending Tower's verified statement, not by the sending agent's
  kind (read in `peer/receiver.ts` check 3), so item 3 is expected to pass without a code change.
- The stand-in relay in `helpers/two-towers.ts` can name a Tower as the coordinator (it did for #2105).
- `AgentPane`'s `opensOn` works for the Manager's tab as for a workspace tab (same component).

## Solution Approaches

- **Fullscreen**: the page reads the address once and hands the pane bundle an options object at
  mount; CSS on the frame hides the page's chrome. Chosen over a new route or a new page: no server
  change, and the workspace page's parameter names are reused.
- **Served state**: a machine-read-only type, judged in the machine-status sources. Rejected: adding
  it to `MachineManagerState`, which `/api/status` polls.
- **Role addition**: a config key appended by the writer (the original issue's design). Rejected: a
  second file under `~/.codev/roles/` by naming convention, which nothing would show in status.

## Open Questions

None blocking. If item 3 shows the Manager treated differently from an architect, the fix stays
within sender/receiver rules already written for architects; no new grant.

## Test Scenarios

1. Fullscreen (Playwright on a built Tower): `?pane=manager&fullscreen=1&view=conversation` shows
   the conversation and its box, the Manager's line, no header, pane switch, strip or **+ Shell**;
   with a shell open and remembered as chosen, still the Manager, and the remembered choice and the
   conversation tab mode in `localStorage` unchanged; Manager stopped: the line says so and Start
   works; `view=conversation` without `fullscreen=1`: the remembered view; `?pane=manager` alone:
   unchanged (strip, **+ Shell**).
2. Unit (apps/web): `MachinePane` in fullscreen renders only the Manager, no strip or **+ Shell**,
   writes no choice; `opensOn` reaches `AgentPane`.
3. Machine read: running with a session (state and `lastDataAt`); terminal id but no session
   (nulls); no terminal (nulls); `/api/status` without the fields; peer projection (no text,
   `activityAt`); validation keeps, accepts absence, drops unknown fields.
4. Role file: config check (absent, relative, empty, non-string, absolute); writer (absent: same
   bytes as today; set: exact format; over a `~/.codev/roles/` override; missing, directory,
   unreadable: throws naming the path); a launch with a missing file ends `failed` with the reason
   and `roleFile` set; a launch without the setting has `roleFile: null`; `afx manager status` line.
5. Coordinator (two built Towers): scenario of item 3, delivered and refused alike, machine read
   allowed then refused; teardown leaves no process, socket or directory.

## Risks and Mitigation

- Judging state per machine read records box readings: the Stuck items already judge per read;
  `/api/status` is left out so the poll adds nothing.
- Fullscreen CSS hiding the Manager's own line: checked in Playwright.
- A role file with a stale conversation: documented (`--new-conversation`), same as shipped-role
  updates today.

## References

- Issue #2493 and its correcting comment (2026-12-19).
- Spec 2041 (Machine Manager), Spec 2105 (remote Manager address), Spec 2245 (Manager conversation
  view and machine-scope state), Spec 2225 (machine shells), Issue #2354 (fullscreen
  `view=conversation`), Spec 2125/2402 (peer reads, coordinator access), Issue #2191 (peer read
  identifiers only).

## Out of Scope

- Rerouting `afx send manager` when the Manager is off.
- A Manager entry in the agents read.
- Telling Codev Cloud which seat is the coordinating agent.
