# Plan: Machine Manager seat for a coordinating agent

**Specification**: [codev/specs/2493-machine-manager-seat-for-a-coo.md](../specs/2493-machine-manager-seat-for-a-coo.md)

## Executive Summary

Four independent pieces, each a commit that builds and passes its tests on its own:

1. **Role file**: `machineManager.roleFile` appended to the role at each launch; unreadable fails
   the launch naming the path; `roleFile` in the Manager's state and `afx manager status`; docs.
2. **Machine read**: the Manager's served agent state in `GET /api/machine` and the peer `machine`
   read.
3. **Manager page by address**: `?pane=manager&fullscreen=1[&view=conversation]` on Tower's page,
   with a Playwright run on a built Tower.
4. **Coordinator reach**: a two-Tower e2e test; a fix only if it fails.

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "role-file", "title": "machineManager.roleFile appended to the Machine Manager role, status and docs"},
    {"id": "machine-read", "title": "The Machine Manager's served agent state in the local and peer machine reads"},
    {"id": "manager-page", "title": "Tower page: the Machine Manager alone and on its conversation by address"},
    {"id": "coordinator-e2e", "title": "Two-Tower proof that the Manager on the coordinator Tower has the coordinator's reach"}
  ]
}
```

## Phase Breakdown

### Phase 1: role-file

**Files**

- `packages/codev/src/lib/config.ts`: `machineManager.roleFile?: string` in `CodevConfig`;
  `validateMachineManagerConfig` refuses a value that is not a non-empty absolute path
  (`path.isAbsolute`), with the section's usual error wording.
- `packages/codev/src/agent-farm/servers/machine-manager.ts`: `writeMachineManagerRole` takes the
  configured `roleFile` (read where the launch already reads the machine config) and, when set,
  reads it (`fs.readFileSync`, a directory or missing file throws) and writes
  `<base role>\n\n## The owner's addition (<path>)\n\n<file text>`. A read failure throws
  `the Machine Manager's role file <path> (machineManager.roleFile in ~/.codev/config.json) could
  not be read: <error>`, which the existing launch path turns into `failed` with that reason (both
  spawn paths call `prepareMachineManagerHome`). The state carries `roleFile` from that launch.
- `packages/types/src/machine-manager.ts`: `roleFile?: string | null` on `MachineManagerState`
  (absent from an older Tower). Set by every launch attempt (fresh, resume, restart, the reconnect
  at Tower start) from the config it read, before the role is written, so a failed attempt keeps it;
  `null` without the setting and in the initial state.
- The resume path also calls `prepareMachineManagerHome` today (both spawn paths do); confirm the
  reconnect's restart options read the file too, and make them if not, so no path skips the check.
- `packages/codev/src/agent-farm/commands/manager.ts`: `afx manager status` prints
  `Role file  <path> (added to the role)` when set.
- Docs: `codev-skeleton/roles/machine-manager.md` (a line on what the owner's addition is: the
  owner's own standing direction, read with the rest of the role); the afx skill's `afx manager`
  section in the four copies (`.claude/` and `.codex/`, both trees), naming the setting and the
  full override (`~/.codev/roles/machine-manager.md`); regenerate the shipped skill hashes
  (`shipped-skill-hashes.ts`, as #2105 did).

**Tests**: config validation (absent, relative, empty, non-string, absolute); the writer (absent:
same bytes as today; set: the spec's exact format; over a `~/.codev/roles/` override; missing,
directory, unreadable: throws naming the path); a launch with a missing file ends `failed` with the
reason and `roleFile` set; without the setting `roleFile: null`; `managerStatus` prints the line.

### Phase 2: machine-read

**Files**

- `packages/types/src/machine-manager.ts`: `MachineReadManager = MachineManagerState & {
  agentState: ServedAgentState | null; lastDataAt: string | null }`; `MachineStatus.machineManager`
  takes it (only there).
- `packages/codev/src/agent-farm/servers/machine-status.ts`: the sources' `machineManager()` is
  joined by `machineManagerAgent(): { agentState, lastDataAt }`, bound in
  `towerMachineStatusSources` to the Manager's live session (`getMachineManagerTerminalId`,
  terminal manager) and `judgeState({ kind: 'machine-manager', scope: null, … }, session).served`;
  no terminal id, or no session for it: both null.
- `packages/codev/src/agent-farm/commands/` (`afx machine` text): the Manager's line adds its served
  state when present; `--json` passes it through.
- `packages/types/src/peer-reads.ts`: `PeerMachineManager` gains optional `agentState:
  PeerAgentState | null` and `activityAt: string | null`; the read rules list both as optional.
- `packages/codev/src/agent-farm/peer/reads.ts`: `projectMachine` fills them through the existing
  `agentStateOf`.

**Tests**: `buildMachineStatus` with a fake source (running with state; terminal id without a
session: nulls; no terminal: nulls); `/api/status` unchanged;
`projectMachine` (identifiers only, no text); `validateReadPage` keeps the fields, accepts their
absence, and an object from a newer Tower with unknown fields still validates.

### Phase 3: manager-page

**Files**

- `packages/codev/templates/tower.html`: read `fullscreen=1` with `pane=manager` into the frame
  (`data-fullscreen`), CSS hiding the header, pane switch, tab column and toasts; in fullscreen do
  not mount the Machine view or the notifications (keep the status poll); pass the page's choice to
  the pane bundle at mount (`mount(element, onShellsPresent, { fullscreen, opensOn })`).
- `apps/web/src/pane/paneApi.tsx`, `MachinePane.tsx`, `MachineManagerPane.tsx`: an options object;
  fullscreen renders `MachineManagerPane` alone (no strip, no **+ Shell**, choice untouched);
  `opensOn` passed to `AgentPane`.
- `packages/codev/playwright.config.ts`: `MACHINE_CONVERSATION_SUITE` gains `**/spec-2493-*.test.ts`.
- New `packages/codev/src/agent-farm/__tests__/e2e/spec-2493-manager-fullscreen.test.ts` on the
  machine-conversation Tower.

**Tests**: vitest for `MachinePane` (fullscreen shows the Manager with a shell remembered, no strip
or **+ Shell**, choice not written) and `MachineManagerPane` (`opensOn` reaches `AgentPane`);
Playwright: the spec's test scenario 1 (conversation and box, no chrome; remembered shell and tab
mode unchanged in `localStorage`; stopped Manager shows its line and Start; `view` ignored without
`fullscreen=1`; `?pane=manager` alone unchanged).

### Phase 4: coordinator-e2e

**Files**

- New `packages/codev/src/agent-farm/__tests__/spec-2493-coordinator-manager.e2e.test.ts` on
  `helpers/two-towers.ts`: relay names mbp the coordinator; devvm at the default; mbp's architect
  and mbp's Manager each send to `afx://devvm/codev:architect`: both delivered, the row's
  `remote_sender.roles` is `['coordinator']` and its sender is `afx://mbp/manager` for the Manager's;
  `afx machine --tower devvm --json` from mbp's Manager carries devvm's Manager `agentState`;
  `afx peer coordinator deny` on devvm: both sends refused alike (same reason) and the read refused;
  teardown leaves nothing.
- A fix in the sender or receiver only if the test shows a difference.

**Tests**: the file itself, run on demand after `pnpm build`, as #2105's.

## Risks and Mitigation

- The judged state records box readings; calling it once per machine read is what the Stuck items
  already do per read, so no new side effect class.
- Tower page CSS: fullscreen must not hide the Manager's own line; checked in Playwright.

## Documentation Updates

- Phase 1: afx skill `afx manager` (four copies), the Machine Manager role, shipped skill hashes.
- Review phase: `docs/releases/UNRELEASED.md` entry; arch.md if the machine read's shape is listed
  there.
