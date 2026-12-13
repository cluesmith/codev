# Plan: A shell on the machine, opened from Tower's machine page

**Specification**: [codev/specs/2225-machine-page-open-a-shell-on-t.md](../specs/2225-machine-page-open-a-shell-on-t.md)

Paths are under `packages/codev/src/agent-farm/` unless they start with another root.

## Executive Summary

The spec's approach 1: machine shells are machine-scope rows of `terminal_sessions`, type `shell`,
shown in the left pane.

Four phases, each one commit or more on the one branch, in one PR:

1. **The records.** The table may hold a machine shell's row, and every reader tells it from the
   Machine Manager's. Nothing creates one yet, so this is safe by itself, and it is the part that
   can lose work, so it comes first.
2. **Tower.** A module that opens, lists, reconnects and closes machine shells, and its routes.
3. **The page.** The strip in the left pane.
4. **The proof.** The issue's "done when" in a browser, at both widths, through a prefix and across a
   Tower restart; documentation; the CI runs.

Two design decisions the spec leaves to the plan:

- **One id.** A machine shell's terminal id, its session process's id and its row's key are the same
  UUID from the start. (A workspace shell's first two differ until a restart.) So `afx rename` and the
  two existing requests by id need no lookup, and a reconnect looks like a creation.
- **How Tower knows a shell ended.** The session manager's `session-exit` event, which it emits only
  when the session process reports its program exited (`terminal/session-manager.ts:571`). The
  terminal's own `exit` event is not used: it also fires, with code -1, when Tower merely lost the
  connection for too long (`terminal/pty-session.ts:603-608`), and that must not delete the row. Tower
  stopping emits neither (`detachShellper`, `pty-manager.ts:576`). This differs on purpose from the
  Machine Manager, whose `watchExit` (`servers/machine-manager.ts:1264`) deletes its row on that
  event too.

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "machine_scope_rows", "title": "Machine-scope shell rows, told apart by every reader"},
    {"id": "shells_in_tower", "title": "Machine shells in Tower: open, list, reconnect, close"},
    {"id": "left_pane_strip", "title": "The strip of terminals in the machine page's left pane"},
    {"id": "browser_proof_and_docs", "title": "Browser proof at both widths, documentation, CI runs"}
  ]
}
```

## Every reader of the terminal records, and what it does with a machine shell's row

Found by searching `packages/`, `apps/` for `terminal_sessions`, for the functions that wrap it, and
for `listSessions()` (the terminals in Tower's memory). "No change" rows were read, not assumed.

### Takes machine shells

| Reader | Today | With a machine shell | Change |
|---|---|---|---|
| Startup reconcile, `servers/tower-terminals.ts:789-810` | Hands every machine-scope row to the Machine Manager | Hands each kind to its owner. Both are set aside before the passes that judge a workspace path, so "no longer exists" and "temporary" never see one | **Phase 1** splits by type; **phase 2** hands shells to their module |
| Husk sweep, `servers/shellper-husk-sweep.ts:100` | Every row with a session process counts as recorded | Counts as recorded, so its process is never swept; once it ends its row is gone, so what is left is | None; test |
| Orphan sweep, `terminal/session-manager.ts:1109` | Spares sessions Tower holds | Spared: reconnected before it runs (`servers/tower-server.ts`) | None; e2e |
| Session log sweep, `servers/tower-server.ts:1057` | Spares logs of terminals in memory | Spared | None; test (its ids come from `listSessions()`) |
| `getTerminalSessionById`, `updateTerminalLabel`, `updateTerminalCommand`, `deleteTerminalSession`, `servers/tower-terminals.ts:441-533` | By id | As any row | None |
| Rename, `servers/tower-routes.ts:1934` | 403 for any machine-scope row | Renames a machine shell, unique among machine shells; still 403 for the Machine Manager | **Phase 2** |
| Terminal deletion by id, `servers/tower-routes.ts:1715` | Deletes the row even if the process outlived the kill | A machine shell goes to the machine shells' close instead | **Phase 2** |
| Session reconnected, `servers/tower-server.ts:746` | By id | As any row | None |

### Takes the Machine Manager only

| Reader | Today | With a machine shell | Change |
|---|---|---|---|
| `persistedMachineManagerRows`, `servers/machine-manager.ts:882` (Start, Restart, Tower's own start) | `WHERE workspace_path IS NULL`: would adopt a shell as the Machine Manager and end the rest | Not seen | **Phase 1**: `type = 'machine-manager'` |
| `adoptMachineManagerSessions`, `servers/machine-manager.ts` | All machine-scope rows | Given only its own | **Phase 1**, at the caller |
| `afx manager attach`, `commands/manager.ts:140,151` | Already asks for the type | Not seen | None; test |
| `isMachineManagerTerminal` | Its own ids | Not one | None |

### Takes workspaces only

| Reader | Today | With a machine shell | Change |
|---|---|---|---|
| Reconcile's workspace passes, `tower-terminals.ts:798-1126` | Rows with a workspace | Not seen | None; test: not deleted, not signalled |
| `getTerminalSessionsForWorkspace`, `getActiveShellLabels`, `deleteWorkspaceTerminalSessions`, `liveSessionsForWorkspace`, the worktree prune, `tower-terminals.ts:500-600, 1176-1245` | `workspace_path = ?` | Never matches NULL | None; test |
| `getAllKnownWorkspacePaths` and the architect lookups, `tower-instances.ts:301,495,511` | `IS NOT NULL`, or by path | Not seen | None; test |
| `workspaceShellpers`, `machine-status.ts:323` | `IS NOT NULL` | Not in any workspace's memory figure; is in the machine's, as the Machine Manager is | None; test |
| Workspace removal, `workspace-removal.ts:134,208` | `IS NOT NULL`, by path | Not seen | None; test |
| `whoami`, `commands/whoami.ts:140` | `IS NOT NULL` | Not seen | None; test |
| `afx attach`, `commands/attach.ts:116`; builder lookup, `lib/builder-lookup.ts:107`; builder activity, `lib/builder-activity.ts:255` | By path and type | Not seen | None |
| Cleanup verdict, `lib/cleanup-verdict.ts:275` | By a builder terminal's id | Never asked | None |
| Windows path canonicalization, `db/canonicalize-workspace-paths.ts` | `IS NOT NULL`, by path | Not seen | None; test |
| Old database steps, `db/migrations.ts` v3 to v29 | Run before any machine shell can exist | Not met | None |

### Leaves machine-scope terminals out

| Reader | Today | With a machine shell | Change |
|---|---|---|---|
| `GET /api/terminals`, `tower-routes.ts:1687` | Leaves out the Machine Manager's | Leaves out machine shells | **Phase 2** |
| What Codev Cloud is sent, `servers/tower-tunnel.ts:171` | Leaves out the Machine Manager's | Leaves out machine shells | **Phase 2** |
| Address book, `afx workspace list`, message routing, agent liveness, `GET /api/machine/agents` | Read the per-workspace registry, where a machine shell never is | Not listed, not addressable | None; e2e |
| Another Tower's reads, `peer/reads.ts` | Built from `/api/machine`, `/agents`, `/decisions` sources | In none of them | None; e2e |

### Reads every terminal's screen or keys, whoever owns it

| Reader | With a machine shell | Change |
|---|---|---|
| `screenPeers`, `servers/mailbox-wiring.ts:753` | A person running an agent by hand in one counts as "another terminal" showing a dialog, as in any plain terminal | None |
| `signInScreenCandidates`, `servers/sign-in-screens.ts:88` | Its program is a shell, so no screen profile: never restarted | None; test |
| `OwnerInputRecorder`, `servers/owner-time.ts:249,362` | No workspace owns it: the owner's input, for none | None; test |
| Partial monitor, `servers/tower-server.ts` | As any terminal | None |

## Phase Breakdown

### Phase 1: Machine-scope shell rows, told apart by every reader

**Dependencies**: PR #2222 merged into main and main merged here, before `tower-terminals.ts` is edited
and before `porch done`. Until then everything else in this phase is done; if it has not merged within
the hour, the architect is told.

#### Objective

`terminal_sessions` may hold a shell with no workspace, and no existing reader does it harm.

#### Files to Create / Modify

- `db/schema.ts`: the table's CHECK, exactly: a NULL `workspace_path` is the Machine Manager or a shell;
  every other type has a workspace; the Machine Manager never has one. Its comments.

  ```sql
  CHECK ((workspace_path IS NULL AND type IN ('machine-manager', 'shell'))
      OR (workspace_path IS NOT NULL AND type <> 'machine-manager'))
  ```
- `db/migrations.ts`: step 31 (the Attention tab's took 30), `rebuildTable(db,
  'terminal_sessions', TERMINAL_SESSIONS_COLUMNS, TERMINAL_SESSIONS_INDEXES, {temporary:
  'terminal_sessions_v31'})` and its marker in one transaction, as v25 does. `GLOBAL_CURRENT_VERSION`.
- `servers/tower-types.ts`: `isMachineManagerSession`, `isMachineShellSession`, beside
  `isWorkspaceSession`.
- `servers/tower-terminals.ts`: the reconcile passes the Machine Manager only its own rows. A machine
  shell's row is kept and logged until phase 2 takes it. Edited only after main is merged with
  PR #2222, which rewrites this file's sweeps; the line numbers above are from before it, and the
  table is checked against the new code then.
- `servers/machine-manager.ts`: `persistedMachineManagerRows` asks for the type.
- `codev/resources/arch.md` Invariant 12, which quotes the old CHECK, and `codev/resources/arch-critical.md`'s
  state fact: here, where the CHECK changes, so no commit carries a false statement.
- Tests, below. The six that assert the newest step's number: `spec-2041-migration-v22`,
  `spec-2093-migration-v23`, `issue-2126-migration-v25`, `spec-2104-migration`,
  `spec-2136-migration-v28`, `spec-2178-migration`.

#### Deliverables

- [ ] The step, with its test
- [ ] The readers changed, with a test for each "Change" and each "test" in the table that belongs to this phase

#### Acceptance Criteria

- [ ] A machine shell's row can be stored; a NULL row of any other type but the Machine Manager's, and
      a Machine Manager row with a workspace, still cannot.
- [ ] Starting, stopping or restarting the Machine Manager, and the startup reconcile, leave a machine
      shell's row and its process alone.
- [ ] Build and unit tests pass.

#### Test Plan

- `__tests__/spec-2225-migration-v31.test.ts` (step 31 since Spec 2209 took 30), through the production runner:
  - from a database at step 29 made with today's schema text (vendored in the test, so it stays
    today's when the schema moves), with rows of every type, a Machine Manager row included, with and
    without the optional columns: after the step every row is equal, column for column, with the same
    count; both indexes are there; the table's definition and columns equal a fresh install's;
  - `sqlite_master` lists the same triggers and other tables before and after;
  - a failed rebuild: a row the new CHECK refuses, put in with `ignore_check_constraints`, makes the
    copy fail; the runner throws, the old table, its rows and indexes are as they were, no
    `_v31` table is left, and the marker is absent;
  - run twice: the second changes nothing; a fresh install stamps the step.
- `__tests__/spec-2041-machine-scope-readers.test.ts`: its machine-scope fixture gains a machine shell's
  row, so every reader it covers is run with both; plus the readers in the table it does not cover yet
  (`getActiveShellLabels`, `deleteWorkspaceTerminalSessions`, `workspaceShellpers`, the manager's
  attach).
- `__tests__/spec-2041-machine-manager-controls.test.ts`: Start with a machine shell's row present
  neither adopts, ends nor deletes it, and does not report "alive but Tower could not reconnect".

### Phase 2: Machine shells in Tower

**Dependencies**: Phase 1

#### Objective

Tower opens, lists, reconnects and closes machine shells over the spec's three routes. Two commits: the
module, its types and its startup wiring with their unit test; then the routes, the two changed
requests by id, the terminal list, the tunnel and the adjacent fix.

#### Files to Create / Modify

- `packages/types/src/machine-shells.ts` (new), `packages/types/src/index.ts`: `MachineShell`,
  `MachineShellState`, `MachineShellsResponse`, `MachineShellResponse`, `MachineShellRefusal`.
- `servers/machine-shells.ts` (new):
  - `initMachineShells(deps)`: log, Tower's port, the session manager; subscribes to `session-exit`.
  - `adoptMachineShells(rows)`: the startup reconcile's. One at a time.
  - `listMachineShells()`, `openMachineShell()`, `closeMachineShell(id)`, `renameMachineShell(id, name)`,
    `isMachineShellTerminal(id)`, `isMachineShellRow(id)`.
  - `machineShellEnv(base, port)`: `sanitizeAgentEnv`, less `CODEV_ARCHITECT_NAME`, plus
    `SHELLPER_SESSION_ID`, `TOWER_PORT`, `CODEV_TOWER_PORT`.
  - Opening and closing run one at a time. Ids being closed are left out of the list, so a close in
    progress does not show as unreachable on another device.
- `lib/platform/command-launch.ts` and its POSIX and Windows halves (`packages/codev/src/lib/platform/`):
  `machineShell(configuredShell)`. POSIX: `$SHELL`, else `os.userInfo().shell`, else an error. Windows:
  `windowsInteractiveShell(configuredShell())` with no workspace; `configuredShell` is the machine
  config's `shell.shell` or the default. This differs from `workspaceShell()` on POSIX, which falls back to
  `/bin/bash` and never fails: the spec names the account's login shell, and a clear error beats a
  `/bin/bash` that may not exist. `workspaceShell()` is left as it is.
- `packages/codev/src/terminal/pty-manager.ts`: `atLimit` and `maxSessions` getters, so the limit can be
  asked before anything starts.
- `servers/tower-terminals.ts`: `saveMachineShellSession` (throws, as the Machine Manager's does); the
  reconcile hands shells to `adoptMachineShells`, in its own try/catch, so one kind's failure does not
  skip the other.
- `servers/tower-server.ts`: init before `initTerminals`; the wiring.
- `servers/tower-routes.ts`: the three routes; rename; delete by id; the terminal list; and the
  adjacent fix, `CODEV_TOWER_PORT` in `handleWorkspaceShellCreate`, in both its ways of starting a shell.
  The non-persistent one gains only that: it has no `TOWER_PORT` or `SHELLPER_SESSION_ID` today because
  those serve `afx rename`, which such a shell cannot keep, and it stays so.
- `servers/tower-tunnel.ts`: leave machine shells out of what Codev Cloud is sent.

How each thing happens:

- **Open**: refuse at the limit, before anything starts; choose the number and name; start the session
  process with the id; read its details before waiting for its replay (an instant exit can remove
  them, #1198); make the terminal; attach; save the row. Any failure after the process starts ends
  it and removes the terminal. If the shell has already exited by then, the row goes with it.
- **End**: on `session-exit` for a machine shell's id, delete the row.
- **Reconnect** (one row, at startup or on a read): not answered and provably gone (no such process, or
  `isShellperPidReused`), or refused on identity: delete the row, signal nothing. Not answered but
  alive: keep it, unreachable. Answered: wait for the replay; if the session manager no longer holds
  it, the shell had already exited, and the row goes (the exit can arrive before anything listens);
  otherwise make the terminal with the same id and attach, as the Machine Manager's reconnect does.
  Modelled on `adoptSessions` (`servers/machine-manager.ts`), not on a workspace shell's creation, and
  carrying its two details: `capRingSeed(replay, id)` for the ring, and `{ mirrorSeed: replay, adopted:
  true }` for the screen mirror. Nothing is extracted from the two existing copies: they differ in
  restart options, in what a failure means and in what is logged, and the risk is in that difference.
- **List**: a row whose terminal is in memory and running is `running`. Any other is tried again, at
  most once every 30 seconds, then is `unreachable`. While Tower still holds a lost connection's
  terminal it is not tried: the terminal manager drops that id 30 seconds after, whoever holds it.
- **Signals**: a shell Tower holds connected is known by its connection, so Close ends it through
  `stopTerminal`, as a workspace shell's close does. Where Tower holds no connection (the reconcile, a
  row found at startup) only PR #2222's `signalRecordedProcess` may decide, and nothing here needs it to:
  such a row is kept or deleted, never signalled. One sentence says so in the code where Close chooses.
- **Close**: `stopTerminal`; if its process outlived the kill, an error naming it, and the row stays.
  A row with no terminal in memory is tried once; still not reached, `UNREACHABLE`.

#### Deliverables

- [ ] The module, the routes and their types
- [ ] The adjacent fix
- [ ] Unit, end-to-end and Windows tests

#### Acceptance Criteria

- [ ] Every row of the spec's request table; the two existing requests by id; the refusals.
- [ ] Two shells survive a Tower restart with the same ids, processes and screens.
- [ ] Every "Change" and "test" in the readers table that belongs to this phase.
- [ ] Build and unit tests pass.

#### Test Plan

- `__tests__/spec-2225-machine-shells.test.ts`: the module against a real database file and a fake
  session manager that can be told to answer, not answer, refuse, exit before or after attaching, or
  lose its connection. Numbers and names, clashes with a renamed shell; two opens at once; every
  failure in the spec's table, at the limit with the real terminal manager and a small limit; each
  reconnect outcome, with no signal sent in any; a lost connection and a Tower shutdown delete
  nothing; the environment.
- `__tests__/spec-2225-machine-shell-routes.test.ts`: statuses and bodies; rename and delete by id for a
  machine shell, a workspace shell and the Machine Manager; the terminal list; `CODEV_TOWER_PORT` in a
  workspace shell.
- `__tests__/tower-tunnel.test.ts`: the list sent to Codev Cloud. `__tests__/peer-path-cases.test.ts`:
  `/api/machine-shells` is not under another Tower's entry point.
- `__tests__/spec-2225-machine-shells.e2e.test.ts`, on a scratch Tower (`helpers/machine-manager-test-tower.ts`:
  own port, agent-farm directory, socket directory, HOME; the stub Machine Manager), its shell
  `/bin/sh`, POSIX only:
  - open: `pwd` is the HOME; the environment, printed by the shell; a second one;
  - nothing workspace-shaped: the routes the Machine Manager's test reads, plus `/api/machine`,
    `/api/machine/agents` and `/api/machine/decisions`, hold neither id nor name;
  - Tower restart: same ids, same processes, the screens' text, the Machine Manager untouched;
  - exit while Tower runs, and while it is stopped: gone from the list, no row; a killed session
    process: gone; restart the Machine Manager: both kinds still as they were;
  - close: a background child of the shell is gone too; close twice; the limit's message;
  - `afx rename` inside one (the built CLI), reaching this Tower by `CODEV_TOWER_PORT`;
  - no key, wrong key, and a Host that is not allowed: for each new route, the same status and body as
    `POST /workspace/<…>/api/tabs/shell`; and with the tunnel's marker and key, the same acceptance.
- `packages/codev/src/__tests__/spec-2225-machine-shells.windows.test.ts`: the model of
  `spec-2041-machine-manager.windows.test.ts`. On native Windows: open, `cd` prints the home, Tower
  stop and start, same process, close ends it.

### Phase 3: The strip of terminals in the left pane

**Dependencies**: Phase 2

#### Objective

The spec's "What the person sees".

#### Files to Create / Modify

- `apps/web/src/pane/MachinePane.tsx` (new): the pane's root, now what `mount` renders. With no shell:
  the Machine Manager as today, with **+ Shell** in its line, fitted without making the line taller or
  wrapping it at 390 px. With one or more: the strip (`role="tablist"`, arrow keys, Home and End, as the
  page's right-hand tabs), **+ Shell**, the chosen terminal.
- `apps/web/src/pane/MachineShellView.tsx` (new): a shell's line, its Close question, its terminal.
- `apps/web/src/pane/machineShellsStore.ts` (new): the list; reads on mounting, every 5 seconds while the
  page is visible, after an action, and when a shell's terminal says its session is gone (the shared
  Terminal's `onPermanentClose`, as the Machine Manager's pane uses it); one read at a time; keeps the
  last list on a failure.
- `apps/web/src/pane/paneChoice.ts` (new): which entry is chosen, and what becomes of it when the list
  changes. A pure function, so every case is a unit test. Remembered in the browser as
  `codev-tower-terminal`.
- `apps/web/src/pane/MachineManagerPane.tsx`: its header and terminal, no longer the region itself;
  a function for its state in a word or two: the spec's six words, and none while it is running or
  its state has not been read yet. `paneApi.tsx`: mounts the root, and tells the page
  whether there is a machine shell (a callback given to `mount`). `pane.css`: the strip;
  **+ Shell** takes the declarations of `.work-btn` (`packages/workspace-views/src/styles.css:87`), which
  this bundle already carries, so it uses the class itself.
- `packages/codev/templates/tower.html`: the phone switch's button reads "Manager and shells" while there is
  a machine shell, "Machine Manager" otherwise. No existing test that presses it changes.

Only the chosen terminal is mounted, so an unchosen one is a window that has left, which the size rule
(Spec 2202, now on main) already handles.

#### Deliverables

- [ ] The strip, with its unit tests
- [ ] The pane's script and style sizes, before and after, in the PR

#### Acceptance Criteria

- [ ] Every sentence of the spec's "What the person sees" that a unit test can check.
- [ ] The pane's stylesheet still styles no class the page uses (the existing check).
- [ ] Build and unit tests pass, `apps/web`'s included.

#### Test Plan

- `apps/web/__tests__/MachinePane.test.tsx`: no shell, no strip, one button; the strip with the first
  shell, gone with the last, closed or ended, here or elsewhere; what `mount`'s callback is told; the
  strip's order and marks; opening, chosen and focused;
  opening refused; Close asks, Cancel, Escape and blur put it back, Close closes and chooses the left
  entry; closing refused; a shell that goes while chosen says so until another entry is chosen; an
  unreachable shell; the Machine Manager off or failed; URLs relative under a prefix; **+ Shell**'s
  accessible name, its title and no `aria-label`; **+ Shell** off while a shell is being opened; a long
  name cut with an ellipsis (its class and the CSS rule); the last shell ending by itself while chosen:
  the Machine Manager shown at once with "Shell 1 has ended." under its line, gone at a click or a key
  in the pane; "Could not read the shells: " with a strip or before the first read, and nothing more
  than today when known to have no shell; keyboard use of the strip.
- `apps/web/__tests__/machineShellsStore.test.ts`: the reading rules, the terminal's "gone" among them;
  `STARTING_UP`; a late answer.
- `apps/web/__tests__/paneChoice.test.ts`: remembered, gone before the first read, gone later, closed here.
- `apps/web/__tests__/MachineManagerPane.test.tsx`: still passes, changed only where the region moved.

### Phase 4: Browser proof, documentation, CI runs

**Dependencies**: Phases 1 to 3

#### Objective

The issue's "done when", done by a browser, and written down.

#### Files to Create / Modify

- `__tests__/e2e/spec-2225-machine-shells.test.ts` (new), run by `playwright.machine-manager.config.ts`
  (port 14103 in CI, which dashboard-e2e.yml already runs): added to `MACHINE_MANAGER_SUITE` in
  `packages/codev/playwright.config.ts`.
- `__tests__/e2e/machine-shells-tower.ts` (new): a Tower this suite starts, stops and restarts itself
  (Playwright's own servers can't be restarted by a test), on `TOWER_TEST_PORT` + 4, with directories
  inside the run's folder, the stub Machine Manager and no IDE. `__tests__/e2e/machine-manager-teardown.ts`
  ends it and its session processes after a crash, as it does the others.
- `codev/reviews/2225-machine-page-open-a-shell-on-t/*.png`: the screenshots, of the page only, looked at
  before they are committed for anything that names the machine or its person.
- `codev/resources/arch.md`: "The Machine Manager and Machine Scope", its "Landing page" paragraph
  included (Invariant 12 and `arch-critical.md` changed in phase 1).
- `codev/reviews/2225-machine-page-open-a-shell-on-t.md`, in the review phase.

#### Deliverables

- [ ] The suite, passing locally and in dashboard-e2e.yml on the branch
- [ ] The Windows workflow on the branch (`suites=true`)
- [ ] Screenshots at 390 × 844 and at desktop width: no shells, and two

#### Acceptance Criteria

- [ ] The spec's success criteria, each by the test named below.

#### Test Plan

At 390 × 844 and at 1280 × 800, in one run of the suite each:

| Success criterion | Test |
|---|---|
| No shells: no strip, only + Shell added | Playwright: the page's parts' boxes with + Shell and as without it are equal for a short state (the state's own box left out: it narrows by design); for a long state at desktop width only the state's own wrapping changes (spec, narrowed in phase 4); the pane's buttons are exactly today's and it |
| The strip and the phone's button name come with the first shell and go with the last | Playwright |
| + Shell, `pwd` is the home directory | Playwright |
| Second shell; reload; both listed with their screens | Playwright |
| Tower restart; both running, same ids, screens | Playwright; e2e for the processes |
| Close asks; Cancel; Close ends its processes | Playwright; e2e for the processes |
| An exited shell goes; the page says so | Playwright, once by typing `exit` and once with a shell whose program exits at once (the last one: back to the Machine Manager, "Shell 1 has ended." until a click); e2e for "while Tower was stopped" |
| The remembered entry | Playwright; `paneChoice.test.ts` |
| Behind a path prefix | Playwright, through `prefix-stand-in.ts`: every request under the prefix |
| No sideways scroll at 360 px with five shells; + Shell visible | Playwright |
| Machine Manager and Tower restarts end no shell | e2e; `spec-2041-machine-manager-controls.test.ts` |
| Stale-row passes leave a machine shell alone | `spec-2041-machine-scope-readers.test.ts` |
| The limit | `spec-2225-machine-shells.test.ts` |
| Refused as the workspace shell route is | e2e |
| Nothing to another Tower, Codev Cloud or the terminal list | e2e; `tower-tunnel.test.ts`; `peer-path-cases.test.ts` |
| Rename; delete by id keeps a survivor's record | routes test; e2e |
| A workspace shell is told its port | routes test |
| The environment | `spec-2225-machine-shells.test.ts`; e2e |
| The database step | `spec-2225-migration-v31.test.ts`; the architect on a copy of a real database |
| Workflows | linked in the PR |

Also in the browser: the Machine Manager off (the run's existing second Tower); two pages on one Tower,
one closing what the other shows.

Before the suite runs here: the 1-minute load is read, and it waits above 30. After it: any process
left from this worktree is ended once and named in the thread.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|---|---|---|---|
| A row is deleted for a shell that still runs | Medium | High: the person loses it | Only `session-exit`, a process provably gone, or a refused identity deletes one; a test per case |
| A reader missed | Low | High | The table above; the e2e restarts Tower and the Machine Manager with shells open |
| The step number clashes | High | Low | Settled at the last merge of main; the number is in three places (the step, the constant, the tests) |
| PR #2222 rewrites the reconcile this edits, and the unit tests it fixes run in the phase checks | High | Medium | Its merge comes first: before that file is edited, and before phase 1 is marked done |
| Five shells and + Shell don't fit 360 px | Low | Low | The strip scrolls inside itself; tested |
| Playwright can't run here | Low | Medium | It runs in dashboard-e2e.yml on the branch |

## Documentation Updates

`codev/resources/arch.md` and `arch-critical.md` (words only; the invariant in phase 1, the rest in
phase 4). The command reference, here and in
`codev-skeleton/`, does not describe the left pane and there is no new command, so neither changes. The
release note is the release's. Lessons go in the review.
