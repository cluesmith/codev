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

- No page header, no pane switch, no tab column, no shell strip; always the Machine Manager, never a
  machine shell, whatever this browser last chose in the strip (and the choice is not changed).
- The Manager's own line stays (its state, Start where offered, a failed start's error): a framed
  page whose Manager is stopped must still say so and offer Start.
- `view=conversation`, read only with `fullscreen=1` (as on a workspace's page), opens the Manager's
  terminal on the conversation view, through `AgentPane`'s `opensOn`, with exactly its rules: never
  remembered; where the view is not offered (setting off, a harness without one) the terminal shows,
  and the conversation opens once it is offered.
- Any other `view` value, or none, leaves the view remembered. `fullscreen=1` without `pane=manager`
  changes nothing on Tower's page. `?pane=manager` without `fullscreen=1` is unchanged.
- Relative URLs as today, so it works under Codev Cloud's `/t/<tower>/` prefix and in a frame.

### 2. The Manager's served state in the machine read

- `GET /api/machine` (and so `afx machine --json`): `machineManager` gains `agentState`
  (`ServedAgentState | null`: null when it has no live terminal) and `lastDataAt` (ISO time of its
  terminal's last output, or null), judged by the same `judgeState` the Stuck items use, once per
  read. Its lifecycle fields are unchanged. `/api/status` and `/api/machine-manager` are unchanged
  (they are polled; judging has the side effect of recording box readings).
- The peer `machine` read: `PeerMachineManager` gains `agentState` (`PeerAgentState | null`, by the
  same projection as an architect's: state, since, needs-input identifiers, no text) and `activityAt`
  (the served state's `activityAt`, an ISO time or null: "last activity", no text). Both optional in
  the read rules (absent from an older Tower). An older asker drops them.
- The agents read (local and peer) stays workspace-only.

### 3. The coordinator's reach from the Manager's seat, confirmed

An end-to-end test on two built Towers and the stand-in relay (as #2105's): with the relay naming
Tower A as the coordinator, `afx send afx://<b>/<workspace>:architect "…"` from A's Machine Manager
is delivered on B at the coordinator's default, as one from A's architect is; after `afx peer
coordinator deny` on B, both are refused alike. If it fails, the fault is fixed in this project.

### 4. A role file added to the shipped role (cheap, so in scope)

- `machineManager.roleFile` in `~/.codev/config.json`: an absolute path. At each launch its text is
  appended to the role found today (the shipped role, or `~/.codev/roles/machine-manager.md` where
  that replaces it), after one blank line and a heading line saying it is the owner's addition.
- Absent: exactly as today. Not a non-empty absolute path: the config is refused with the usual
  `machineManager.roleFile in ~/.codev/config.json must be an absolute file path` error.
- Named but unreadable (missing, a directory, no permission): the launch fails and the Manager's
  state is `failed` with a reason naming the path and the error; no silent fall back to the shipped
  role alone. `afx manager start` therefore fails naming the path.
- `MachineManagerState` gains `roleFile: string | null`: the file appended at the current or last
  launch. `afx manager status` prints `Role file  <path> (added to the role)` when set.
- Docs: the afx skill's `afx manager` section and the Machine Manager role, in both trees, say how to
  give the seat more role text (the setting; the full override as before).

## Constraints

- Two trees: the role and the afx skill change in `codev-skeleton/` (shipped) and `codev/` where a
  copy exists; `.claude/skills/afx` hashes regenerated where the repo keeps them.
- No change to who may send to `manager`, run `afx notify`, hold or unhold; `afx send manager` with
  the Manager off stays refused. Nothing widens on the receiving side; no new grant word.
- Codev Cloud's side is out of scope.
- The peer read stays identifiers and times only (Issue #2191): no text of the served state.

## Success Criteria

1. `?pane=manager&fullscreen=1&view=conversation` on a built Tower opens the Manager's conversation
   with its typing box and nothing else of the page but the Manager's line; verified in a browser
   (Playwright), including a remembered shell choice not winning and `view` ignored without
   `fullscreen=1`.
2. `GET /api/machine` carries `machineManager.agentState` and `lastDataAt`; the peer machine read
   carries `agentState` and `activityAt` for the Manager; unit tests on both projections, and an
   older-reader test that drops the fields.
3. The two-Tower e2e test passes: the Manager on the coordinator Tower is delivered and refused
   exactly where an architect there is.
4. With `machineManager.roleFile` set, the role in the Manager's home holds the base role then the
   file's text; with the file missing, `afx manager start` fails naming the path; `afx manager
   status` shows the file. Unit tests on the writer and the config check.
5. Build and unit tests pass; docs updated in both trees.

## Out of Scope

- Rerouting `afx send manager` when the Manager is off.
- A Manager entry in the agents read.
- Telling Codev Cloud which seat is the coordinating agent.
