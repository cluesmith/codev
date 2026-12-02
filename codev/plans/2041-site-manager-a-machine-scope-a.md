# Plan: Site Manager — a machine-scope agent in Tower, and a two-pane Tower landing page

**Specification**: [codev/specs/2041-site-manager-a-machine-scope-a.md](../specs/2041-site-manager-a-machine-scope-a.md)
(approved 2026-12-02, owner via the architect)

## Executive Summary

The spec's decided approaches, in build order:

- **Machine scope in the data model** (open point 1, option A): a nullable `workspace_path`
  (NULL = machine scope) and a new terminal type `site-manager`, in `terminal_sessions` and
  `mailbox`, plus a one-row identity table. Each reader that must not see the Site Manager gets
  an explicit filter. Each reader that must see it gets an explicit machine-scope branch: the
  startup reconcile, both reconnect-restart paths and every mailbox path.
- **One Site Manager per Tower**, started automatically after Tower's reconcile. It runs in
  `<agent-farm dir>/site-manager/` with any supported harness, and is addressed as `manager`.
- **The landing page** (open point 2, option A): `tower.html` stays the page. It gains a two-pane
  frame. The left column mounts a small pane built from `apps/web` (reusing `Terminal`). The
  right column holds a plain tab bar: Home (today's page) and Machine (`/api/site`).

The work lands as **two pull requests**, as the spec requires, under this one porch project.
- **Pull request 1, the Site Manager:** phases 1–8 on `builder/spir-2041`. It opens after
  phase 8 and is recorded with `porch done 2041 --pr N --branch builder/spir-2041`, which records
  it without advancing a phase. Whether to merge it is the human's decision, relayed by the
  architect. The merge is recorded with `porch done 2041 --merged N`.
- **Pull request 2, the landing page:** phases 9–11. Its branch, `builder/spir-2041-page`, is cut
  as the builder role prescribes for sequential pull requests:
  `git fetch origin main && git checkout -b builder/spir-2041-page origin/main`, once pull
  request 1 has merged. If pull request 1 is still in review when phase 8 ends, I tell the
  architect and ask whether to wait or to stack the branch on pull request 1's head; that is the
  architect's call. Porch's review phase and `pr` gate then cover pull request 2.

Paths: bare `servers/`, `commands/`, `db/`, `utils/`, `lib/` and `peer/` are under
`packages/codev/src/agent-farm/`; every other path is written in full.

Machine care applies to every phase. The full suite runs at most once per phase, and only below
load 12. Targeted test files run while working. Tower restarts are proven only in test Towers
and the two-Tower harness, never on the live Tower. UI is verified in a browser with Playwright.

### Fixed here, so phases do not re-decide them

| Item | Decision |
|---|---|
| Migration | v22: rebuild `terminal_sessions` (nullable `workspace_path`, type adds `site-manager`) and `mailbox` (nullable `workspace_path`); create `site_manager` (one row: `id = 1`, `session_id`, `harness`, `updated_at`) |
| Identity variable | `CODEV_SITE_MANAGER=1`, set only in its terminal; `CODEV_ARCHITECT_NAME` is cleared there |
| Test switch | `CODEV_TOWER_SITE_MANAGER=off` disables it whatever the config says. `CODEV_TOWER_SITE_MANAGER_COMMAND=<cmd>` replaces its command with a stub. Every test launcher sets `off` unless the test asks for a stub |
| Grace period for *not ready* | 45 s from launch. Phase 4 measures claude and codex cold starts in a fresh directory and records them in the review. If a measured cold start plus 50% exceeds 45 s, the figure rises, never above 60 s |
| Tower routes | `GET /api/site-manager` (state); `POST /api/site-manager/start`, `/stop`, `/restart`; `GET /api/site`; `POST /api/workspaces/remove-records` (purge after deletion; called only by `afx workspace remove`) |
| Pane assets | A second Vite build (`apps/web/vite.pane.config.ts`) runs after the dashboard's build. It emits exactly two files, `site-manager-pane.js` and `site-manager-pane.css` (no code splitting), into `apps/web/dist/pane/` without emptying `dist`. `copy-dashboard` then carries them into `packages/codev/dashboard-dist/pane/`. They are served by a prefix branch for `GET /pane/` beside the `/workspace/` branch in `tower-routes.ts`; the `ROUTES` table takes only exact keys. A `<script>` or `<link>` tag cannot send the key header, so `isPublicRoute` (`utils/server-utils.ts`) allows keyless GET of exactly those two file names and nothing else under `/pane/` |
| Pane API | The pane's script defines `window.codevSiteManagerPane = { mount(el), update(state) }`. `tower.html` calls `update` from its existing 5 s `/api/status` poll |
| Harness checks | Move out of `packages/codev/src/commands/doctor.ts` into `packages/codev/src/lib/harness-checks.ts`, async only (doctor is already async). The pieces that move: `commandExists` and `runCommand`, the install and verify tables (`VERIFY_CONFIGS` and its neighbours), `checkClaude` and `verifyClaudeViaCli`. Spawning stays on `commandLaunch().spawn`, which keeps Windows `.cmd` wrapping. The caller passes `{ root, env }`: doctor passes its workspace root and dotenv env, keeping the #1323 guard; Tower passes `os.homedir()` and its own env, so the claude auth mode comes from machine config only, never from Tower's cwd. "Signed in" means the harness CLI's own login (`claude auth status`, `codex login status`) |
| Harness-check refresh | `tower-server.ts` starts the refresher after the server listens and never awaits it. It runs once, then every 10 min on an unref'd timer; a failed check keeps the last result and records the error. Shutdown clears the timer. `GET /api/site` only reads the cache |
| Shared contracts | `packages/types/src/` gains `SiteManagerState` (phase 4), `SiteStatus` (phase 6) and the address-book machine-scope slot (phase 5), exported from `packages/types/src/index.ts`. `packages/sdk/src/tower-client.ts`: `TowerStatus` gains `siteManager?`, and `TowerClient` gains `getSiteManager()`, `siteManagerAction(start | stop | restart)` and `getSiteStatus()`. The CLI and the pane use these |
| Terminal listings | The Site Manager's terminal is left out of the cloud tunnel's terminal metadata (`tower-tunnel.ts`, which otherwise reports unknown terminals with `workspacePath: ''`) and out of `GET /api/terminals`. It is reached through `/api/site-manager`'s `terminalId`. If the real cloud proxy needs terminal metadata to route the pane's socket, that goes to the architect before any workaround (spec constraint) |
| Live terminal handle | The Site Manager's live terminal is held in `servers/site-manager.ts`, never in `workspaceTerminals`, whose keys `getAllKnownWorkspacePaths` lists as workspaces |
| Role resolution | A dedicated two-step resolver: `~/.codev/roles/site-manager.md`, then the package skeleton. It never calls `resolveCodevFile(homedir)`, which would add `~/codev/` and a home-rooted cache, and no Site Manager code path calls `findWorkspaceRoot()` |
| Readiness sampling | `servers/site-manager.ts` classifies the Site Manager terminal's screen mirror (the buffer the render gate reads, through `classifyBuffer`) every 1 s from each launch until it is ready. Once *not ready*, every 5 s, so it can flip to *running*. It stops sampling once running. A null `gateScreen` (no output yet) counts as not yet ready |
| Cloud reach | `/api/site-manager/*` is not in the tunnel's blocked path segments, so the pane's Start, Stop and Restart work through the cloud proxy, as `/api/launch` does. This is deliberate (R5, R7): a cloud-authenticated owner can start a local harness. It is not to be "fixed" by blocking the segment |
| Machine refresh | Tower re-runs the harness checks at startup, then at most every 10 min. The Machine tab polls `/api/site` every 10 s while shown and visible |

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "phase_1", "title": "Machine scope in the database"},
    {"id": "phase_2", "title": "Address grammar, reservation and identity"},
    {"id": "phase_3", "title": "The Site Manager session"},
    {"id": "phase_4", "title": "Lifecycle states and controls"},
    {"id": "phase_5", "title": "Mail to and from the Site Manager"},
    {"id": "phase_6", "title": "Site status"},
    {"id": "phase_7", "title": "Workspace setup"},
    {"id": "phase_8", "title": "Workspace removal"},
    {"id": "phase_9", "title": "The Site Manager pane"},
    {"id": "phase_10", "title": "Two-pane landing page with machine tabs"},
    {"id": "phase_11", "title": "Cloud proxy and parity coverage"}
  ]
}
```

## Phase Breakdown

### Phase 1: Machine scope in the database

**Dependencies**: None

#### Objective

Let a terminal, a mail row and an identity belong to the machine, and make every existing reader
safe with such rows present. Nothing creates them yet.

#### Files to Create / Modify

- `packages/codev/src/agent-farm/db/migrations.ts`: v22, two table rebuilds and the
  `site_manager` table; `GLOBAL_CURRENT_VERSION = 22`.
- `packages/codev/src/agent-farm/db/schema.ts`: fresh schema equal to the migrated one.
- Row and type definitions:
  - `servers/tower-types.ts`: `DbTerminalSession.workspace_path: string | null`;
  - `packages/sdk/src/tower-client.ts`: `TerminalType` adds `'site-manager'`;
  - the mailbox row type: `workspace_path: string | null`.
- The nullable type forces compiler-driven edits beyond the audit, so this phase is larger than
  its reader list:
  - `servers/tower-routes.ts` (about 5 sites);
  - `servers/mailbox-delivery.ts` (about 5);
  - `peer/receiver.ts` (2);
  - `state.ts`;
  - `servers/tower-terminals.ts` (about 16).
  Each becomes a filter or a narrowing, never a cast that hides NULL.
- Reader audit, an explicit `workspace_path IS NOT NULL` filter or a machine-scope branch in each:
  - `servers/tower-instances.ts` (`getAllKnownWorkspacePaths`, `getKnownWorkspacePaths`);
  - `servers/tower-terminals.ts` (reconcile: a machine-scope row is left untouched until phase 3
    claims it, never killed, and never passed to `getWorkspaceTerminalsEntry` or
    `registerKnownWorkspace`, whose `known_workspaces` row would persist);
  - `commands/whoami.ts` (running list);
  - `lib/builder-lookup.ts`;
  - `db/canonicalize-workspace-paths.ts`;
  - `commands/attach.ts`;
  - `servers/shellper-husk-sweep.ts` (confirm pid-only; no change expected).
  - Non-SQL enumerations are audited too: the `workspaceTerminals` map, `tower-tunnel.ts`'s
    terminal metadata (every `manager.listSessions()` entry), and `GET /api/terminals`
    (`handleTerminalList`). Phase 3 wires their exclusions.
  - Plus any reader the audit finds: every `FROM terminal_sessions` and `FROM mailbox` outside
    `WHERE workspace_path = ?` / `WHERE id = ?`. Already checked and safe: `lib/builder-activity.ts`
    (scoped by workspace). `db/consolidate.ts` reads neither table.
- Tests:
  - `__tests__/spec-2041-migration-v22.test.ts`;
  - `__tests__/spec-2041-machine-scope-readers.test.ts`.

#### Deliverables

- [ ] Migration v22 and the matching fresh schema.
- [ ] Each whole-table reader handles a NULL `workspace_path`: it filters the row out or
      branches on machine scope, and never crashes or lists the row as a workspace.
- [ ] The reader list is recorded in the thread, so phase 5's mailbox audit and the review can
      check it.

#### Acceptance Criteria

- [ ] Test 7: a populated v21 database (architect, builder and shell sessions, held mail)
      migrates with every row intact. The migrated schema equals a fresh install's. The CHECK
      accepts `site-manager` and rejects an unknown type.
- [ ] Test 6, data half: with a machine-scope row inserted, the row appears in none of these:
      `getAllKnownWorkspacePaths`, `getKnownWorkspacePaths`, `getInstances`, whoami's running
      list, the builder lookup. The reconcile leaves it in place and its shellper alive, and
      writes no `known_workspaces` row for it.
- [ ] Build passes; the full suite passes once.

#### Test Plan

Unit tests against temporary databases (the existing migration-test pattern). One test per
audited reader with a NULL row present.

### Phase 2: Address grammar, reservation and identity

**Dependencies**: None (it can be built before or after phase 1)

#### Objective

`manager` means the Site Manager in every function that defines an address, and an agent can
know it is the Site Manager.

#### Files to Create / Modify

- `packages/types/src/api.ts` / `messaging.ts`: `AddressAgent` gains
  `{ kind: 'site-manager' }`. The address book response gains an optional machine-scope slot
  type; `AddressBookAgent.kind` is unchanged.
- `packages/sdk/src/address.ts`:
  - parse: bare `manager`; `afx://[owner@]tower/manager`, the one remote address with no
    workspace;
  - complete: never adds a workspace;
  - format: `manager`, or `afx://…/manager`, keeping the read-back invariant;
  - compare.
  - `RESERVED_WORKSPACE_NAMES` adds `manager`; an explicit name already set to `manager` keeps
    working in the workspace position.
- Consumers that switch on the agent kind:
  - `servers/tower-messages.ts`: `codev:manager` is refused with "the Site Manager belongs to no
    workspace; address it as `manager`". Delivery itself comes in phase 5; until then a
    `site-manager` address is refused as not yet deliverable.
  - `commands/send.ts` and the VS Code extension's address code: handle the kind, with no UI.
  - The peer seam: `peer/sender.ts` (outbound) and `peer/receiver.ts` / `peer/contract.ts`
    (inbound wire decoding). These branch `kind === 'architect' ? … : <id>` today. The new kind
    is refused explicitly at both seams, as not yet deliverable across Towers, and never falls
    into the id branch.
- Reservation:
  - `commands/workspace-name.ts`;
  - `commands/workspace-add-architect.ts` / `sdk/architect-name.ts`;
  - builder and shell id validation (`sdk/agent-names.ts`, `utils/agent-names.ts`).
- `commands/whoami.ts`: identity type `site-manager`, name and address `manager`, no workspace,
  in text and `--json`. Both identity variables set is an error.
- Tests:
  - `packages/sdk/src/__tests__/address-site-manager.test.ts`;
  - `__tests__/spec-2041-reservation.test.ts`;
  - `__tests__/spec-2041-whoami.test.ts`;
  - `packages/sdk/src/__tests__/address.test.ts`: its exact `RESERVED_WORKSPACE_NAMES` assertion
    gains `manager`;
  - rows for the new kind in both conformance suites: `__tests__/address-conformance.test.ts` and
    `apps/vscode/src/__tests__/address-conformance.test.ts`;
  - a peer seam test: an outbound and an inbound `site-manager` address are refused with the
    not-yet-deliverable message.

#### Deliverables

- [ ] The grammar revision across parse, complete, format and compare. Every other remote address
      still fails `REMOTE_NO_WORKSPACE`.
- [ ] `manager` is reserved for workspace names, architect names and builder or shell ids.
- [ ] whoami reports the third identity type.
- [ ] The sdk keeps zero runtime dependencies (its boundary test passes).

#### Acceptance Criteria

- [ ] Tests 9, 10 and 11 as the spec states them.
- [ ] Build passes; the full suite passes once.

#### Test Plan

Pure unit tests for the grammar, including the read-back invariant over the new forms. Command
tests for the reservations and for whoami, run with each combination of the identity variables.

### Phase 3: The Site Manager session

**Dependencies**: Phase 1, Phase 2

#### Objective

Tower starts one Site Manager in machine scope, persists it, reconnects to it, restarts and
resumes it, and never reaps it as a husk. Test Towers never start a real harness.

#### Files to Create / Modify

- `packages/codev/src/agent-farm/servers/site-manager.ts` (new):
  - resolves the home directory (`<agent-farm dir>/site-manager/`, created if missing) and the
    harness (`shell.siteManager` → `shell.architect` → default, and `shell.siteManagerHarness` →
    `shell.architectHarness` → detection, through `HarnessProvider`, from machine config only);
  - writes the role file and spawns the persistent terminal with the identity variable;
  - holds the live terminal handle itself, never in `workspaceTerminals`;
  - persists the session row and the identity record;
  - applies the crash-loop guard architects use, and resumes on Claude from the stored id;
  - honours `siteManager.enabled` and the test switch.
- `servers/tower-terminals.ts`: the reconcile's machine-scope branch (reconnect a `site-manager`
  row; when configured off, stop it and remove its row, keeping the identity record), and the
  same branch in the on-the-fly reconnect path. Restart options for `site-manager` come from
  `site-manager.ts`, not from a workspace's config.
- `servers/tower-tunnel.ts` and `servers/tower-routes.ts` (`handleTerminalList`): leave the Site
  Manager's terminal out of the tunnel's terminal metadata and out of `GET /api/terminals`.
- `servers/architect-session-holder.ts`: a machine-scope identity
  (`shellper-main.js` + session id + cwd = home + `CODEV_SITE_MANAGER`).
- `servers/tower-server.ts`: start the Site Manager after `reconcileTerminalSessions()`, never
  blocking or failing Tower's start.
- `utils/config.ts` and `packages/codev/src/lib/config.ts`: the keys `siteManager.enabled`,
  `siteManager.workspacesDir`, `shell.siteManager` and `shell.siteManagerHarness`, read from
  machine config only.
- `utils/roles.ts`: the dedicated two-step resolver for `site-manager` (`~/.codev/roles/`, then
  the package skeleton). It is not `resolveCodevFile`.
- `codev-skeleton/roles/site-manager.md` (new): the role prompt the spec describes. It names
  commands that phases 4–8 add in the same pull request.
- Test launchers set `CODEV_TOWER_SITE_MANAGER=off`:
  - `__tests__/helpers/tower-test-utils.ts`;
  - `__tests__/helpers/two-towers.ts`;
  - `__tests__/e2e/global-setup.ts`;
  - each test that spawns `tower-server` directly.
  - `__tests__/spec-2041-test-tower-switch.test.ts` scans test sources: every place that launches
    `tower-server` goes through a helper or sets the switch.
- Tests:
  - `__tests__/spec-2041-site-manager-session.e2e.test.ts` (a stub harness script under
    `__tests__/helpers/`);
  - `__tests__/spec-2041-session-holder.test.ts`;
  - `__tests__/spec-2041-site-manager-config.test.ts`. It covers the command and harness fallback
    chains (`siteManager` → architect → default). A project's and a workspace-local config that
    set `shell.architect` or `shell.siteManager` change nothing for the Site Manager. Neither the
    role resolver nor the home's role file depends on a workspace;
  - `packages/codev/src/__tests__/spec-2041-site-manager.windows.test.ts`, Windows-gated (after
    `tower-lifecycle.windows.test.ts`): the home directory, spawn and reconnect (spec test 8's
    first half).

#### Deliverables

- [ ] A Site Manager starts with Tower, in machine scope, in its home, with its role file.
- [ ] Reconnect after a Tower restart; harness restart with the crash-loop guard; resume on
      Claude.
- [ ] Never reaped as a husk; never listed as a workspace.
- [ ] Configured off: no Site Manager is started, and a persisted one is stopped.
- [ ] A test Tower never starts a real harness.

#### Acceptance Criteria

- [ ] Test 1.
- [ ] Test 2, in the test Tower and the two-Tower harness: the same shellper and process, no
      second Site Manager, nothing in the husk preview.
- [ ] Test 3.
- [ ] Test 4's configured-off half, including a persisted live session.
- [ ] Test 5.
- [ ] Test 6's Tower half (`/api/workspaces`, `/api/status`, `afx workspace list`).
- [ ] Test 15b.
- [ ] The test-switch conformance test.
- [ ] The configuration-precedence test.
- [ ] With a live Site Manager, and again after a Tower restart in the test Tower:
  - neither `getAllKnownWorkspacePaths` nor the `workspaceTerminals` keys contain its home or an
    empty key;
  - `known_workspaces` has no NULL or empty row;
  - the tunnel's terminal metadata and `GET /api/terminals` do not list its terminal.
- [ ] Build passes; the full suite passes once.

#### Test Plan

e2e tests against isolated test Towers (`CODEV_AGENT_FARM_DIR`), with the stub harness supplied
through `CODEV_TOWER_SITE_MANAGER_COMMAND`. A Tower is restarted only inside the test. By hand,
for acceptance: claude and codex as the Site Manager's harness, on an isolated test Tower on
another port, never the live one.

### Phase 4: Lifecycle states and controls

**Dependencies**: Phase 3

#### Objective

The Site Manager's state is always known and never silently stuck, and a person controls it
from the CLI.

#### Files to Create / Modify

- `servers/site-manager.ts`:
  - the states `starting | running | not-ready | stopped | off | failed`, with `reason`,
    `readinessKnown`, `since` and `terminalId`;
  - readiness through the render gate's screen classification (`empty` against
    `no-composer-marker`), sampled as fixed above and launch-scoped, with the grace period above
    and one notification broadcast through the existing notifications;
  - start, stop and restart serialised behind one lock, and idempotent.
- `servers/tower-routes.ts`: the `/api/site-manager` routes; `siteManager` in `/api/status`.
- `packages/types/src/site-manager.ts` (new), exported from `packages/types/src/index.ts`:
  `SiteManagerState`.
- `packages/sdk/src/tower-client.ts`: `TowerStatus.siteManager?`, `getSiteManager()` and
  `siteManagerAction()`. `afx manager` uses them.
- `commands/manager.ts` (new) and `cli.ts`: `afx manager start|stop|restart|status [--json]|attach`.
  `attach` reuses `afx attach`'s terminal attach.
- `commands/status.ts`: the Site Manager under the Tower, with the not-ready remedy.
- Tests:
  - `__tests__/spec-2041-lifecycle.e2e.test.ts`;
  - `__tests__/spec-2041-readiness.test.ts`, with recorded claude and codex trust and sign-in
    screens as fixtures under `__tests__/fixtures/`, and a null mirror counting as not yet ready;
  - a contract test: `/api/site-manager` and `/api/status`'s `siteManager` carry exactly
    `SiteManagerState`'s fields.

#### Deliverables

- [ ] The state contract, as the spec gives it.
- [ ] The not-ready state and its single notification.
- [ ] The `afx manager` commands and routes, idempotent and serialised.
- [ ] Measured cold-start times recorded in the thread, with the grace figure confirmed or raised.

#### Acceptance Criteria

- [ ] Test 4's start-when-off half.
- [ ] Test 4a, including a slow boot inside the grace period raising no notification.
- [ ] Test 4b.
- [ ] `afx status` and `afx manager status` give the remedy text.
- [ ] Build passes; the full suite passes once.

#### Test Plan

A stub harness that shows a trust-style screen and then, on a signal, its ready prompt. The
classifier is also tested against recorded real screens. The concurrency test fires two starts
at once and counts terminals.

### Phase 5: Mail to and from the Site Manager

**Dependencies**: Phase 2, Phase 4

#### Objective

`afx send manager` works from anywhere on the Tower, the Site Manager writes to workspaces by
qualified address, and no machine-scope mail is ever stuck without a reason.

#### Files to Create / Modify

- `db/mailbox.ts`: each query that selects or updates by scope matches machine scope explicitly:
  drain, hold-reason update, supersede, dismiss, escalation, held counts, held-mail notices.
  There are 8 `workspace_path = ?` sites today.
- `servers/tower-messages.ts`:
  - `locateWorkspace` resolves `site-manager` to machine scope;
  - a sender with no workspace must name one (a bare `architect` or a bare id from the Site
    Manager is refused with "name the workspace");
  - headers name the Site Manager, and reply lines work;
  - `afx://<this-tower>/manager` resolves locally, and another Tower's is refused as not yet
    deliverable.
- `servers/mailbox-delivery.ts`, `mailbox-wiring.ts`, `session-submit.ts`: resolve the live
  session for `(machine scope, manager)` through `resolveLiveSessionForAgent`'s machine-scope
  branch, which reads the handle held by `site-manager.ts`; delivery goes through the gate and the submit lock as
  for any agent.
- The held response and held-mail notice add "not ready" detail while the Site Manager is not
  ready. The reason stays `busy`.
- `commands/inbox.ts`: machine-scope listing from its terminal.
- `servers/tower-address-book.ts`: the machine-scope slot, typed in `packages/types/src/api.ts`
  beside the address book's other types.
- `commands/workspace-list.ts`: a `manager` row, apart from the workspace rows.
- Tests:
  - `__tests__/spec-2041-mailbox-machine-scope.test.ts` (a test per mailbox path);
  - `__tests__/spec-2041-send-manager.e2e.test.ts`.

#### Deliverables

- [ ] Delivery to `manager`, and from it, with headers and reply lines.
- [ ] Every mailbox path matches machine scope explicitly.
- [ ] The address book slot and the `afx workspace list` row.

#### Acceptance Criteria

- [ ] Test 4c.
- [ ] Tests 12, 13, 14, 15 and 15a.
- [ ] A grep check in the mailbox test: no mailbox query that serves the Site Manager relies on
      `workspace_path = ?` alone.
- [ ] Build passes; the full suite passes once.

#### Test Plan

Unit tests per mailbox query, with machine-scope rows present. e2e tests sending from an
architect, a builder and a shell outside any workspace to a stub Site Manager, covering the busy
→ drain and respawn → drain sequences. Every send goes through the real `afx send` path.

### Phase 6: Site status

**Dependencies**: Phase 4

#### Objective

One call tells the Site Manager, and later the Machine tab, how the machine stands.

#### Files to Create / Modify

- `packages/codev/src/lib/harness-checks.ts` (new): the claude, codex and opencode install and
  sign-in checks, moved out of `packages/codev/src/commands/doctor.ts`, async only. They take
  `{ root, env }` and spawn without blocking the event loop.
- `packages/codev/src/commands/doctor.ts`: awaits the moved checks with its workspace root and
  dotenv env, as today; the #1323 test-isolation guard is kept; its output is unchanged.
- `servers/site-status.ts` (new):
  - load and CPU count;
  - memory, fleet RSS and RSS by workspace from `process-census.ts`;
  - volumes, through `fs.statfs` plus `stat().dev` dedup;
  - workspaces with their live agents;
  - each workspace's repository: the origin URL read from `.git/config`, with no network call,
    and userinfo stripped in the URL and scp forms by a pure function;
  - the Codev version;
  - cached harness checks with `checkedAt`;
  - the Site Manager's state.
  - An unreadable metric is `null` with a reason.
- `servers/tower-routes.ts`: `GET /api/site`, behind the key.
- `servers/tower-server.ts`: start the harness-check refresher after `listen`, without awaiting
  it, and clear its timer in the shutdown path.
- `packages/types/src/site-status.ts` (new), exported from `packages/types/src/index.ts`:
  `SiteStatus`. `packages/sdk/src/tower-client.ts`: `getSiteStatus()`, used by `afx site`.
- `commands/site.ts` (new) and `packages/codev/src/agent-farm/cli.ts`: `afx site [--json]`.
- Tests:
  - `__tests__/spec-2041-site-status.test.ts`;
  - `__tests__/spec-2041-strip-userinfo.test.ts`;
  - `__tests__/spec-2041-harness-checks.test.ts` (stub CLIs on `PATH`; doctor's output compared
    before and after the move);
  - `__tests__/spec-2041-harness-refresh.test.ts` (fake timers): one run at start, then every
    10 min; a failing check keeps the last result with its error; shutdown clears the timer; the
    route never starts a check; Tower's claude check resolves its auth mode from the home
    directory, whatever Tower's cwd;
  - a contract test: `/api/site` carries exactly `SiteStatus`'s fields;
  - the Windows-gated test from phase 3 gains `/api/site`'s volumes, told apart by device id on
    a real Windows volume (spec test 8's second half).

#### Deliverables

- [ ] The site status contract, as the spec gives it.
- [ ] Harness checks shared with doctor and never run on the request path.
- [ ] No credential can appear in the response.

#### Acceptance Criteria

- [ ] Tests 16 and 16a.
- [ ] A harness check that sleeps 10 s does not delay `GET /api/site`.
- [ ] Doctor's harness section is byte-identical before and after the move, with the same stub
      CLIs.
- [ ] Build passes; the full suite passes once.

#### Test Plan

Unit tests with injected `os`, `statfs` and census sources, including two workspaces on one
device, an unreadable `statfs` and missing census data. The userinfo stripper is tested on
https, http, ssh and scp forms, and on ones with no userinfo. e2e test: `GET /api/site` on a
test Tower, with and without the key.

### Phase 7: Workspace setup

**Dependencies**: Phase 3 (config keys)

#### Objective

The Site Manager can set up a workspace from a repository in one command, and no source it is
handed can make git run a command.

#### Files to Create / Modify

- `commands/workspace-setup.ts` (new):
  - the source allowlist (https, ssh, scp form, absolute local path), with refusals before git
    runs: remote-helper forms, other schemes, a leading `-`;
  - the destination rules (`<dir>` or `siteManager.workspacesDir/<name>`, a safe single
    component inside it, and a destination that must not exist);
  - `git clone` through `spawn` in argument form, no shell, `--` before the source, and
    `GIT_ALLOW_PROTOCOL=https:ssh:file` plus `protocol.ext.allow=never`;
  - launch through `POST /api/launch`;
  - failure handling as the spec states: a failed clone removes what it created and registers
    nothing; a failed launch leaves the clone and exits non-zero with the path and error.
- `packages/codev/src/agent-farm/cli.ts`: `afx workspace setup <repo> [<dir>]`.
- Tests: `__tests__/spec-2041-workspace-setup.test.ts` (a local bare repository, every refusal
  form, a spy on `spawn`).

#### Deliverables

- [ ] `afx workspace setup`, as the spec states.

#### Acceptance Criteria

- [ ] Test 17.
- [ ] `ext::sh -c …`, another `<transport>::` form and a `-`-leading source never reach git
      (asserted with the spy).
- [ ] Build passes; the full suite passes once.

#### Test Plan

Unit tests on temporary directories and a local bare repository. An e2e test: setup → launched →
appears in `afx workspace list` and `/api/workspaces`.

### Phase 8: Workspace removal

**Dependencies**: Phase 6, Phase 7

#### Objective

The Site Manager can remove a workspace without ever deleting work it should not, and Tower's
records follow only once the directory is gone. That completes pull request 1.

#### Files to Create / Modify

- `commands/workspace-remove.ts` (new):
  - dry run by default;
  - the always-refused list: running (live terminal, session row or known process), symlinked
    target, home and root, the Site Manager's home, the agent-farm directory, a target nested in
    or containing another workspace, and mount points and reparse points found by walking the
    tree with `lstat`, comparing `dev` and checking reparse attributes on Windows;
  - the unsaved-work checks from local refs only, across builder worktrees and submodules;
  - re-checks at `--yes`;
  - deletion that never follows a link or crosses a device;
  - then `POST /api/workspaces/remove-records`;
  - partial-failure reporting.
- `servers/tower-routes.ts` and `servers/tower-instances.ts`: the purge route. It checks for
  itself that the workspace's directory no longer exists and that the workspace is not running,
  and refuses otherwise, whatever the caller did before. It removes the registry entry, the
  architect and builder records, session rows, file tabs, cron state and peer grants, and
  dismisses held mail.
- `packages/codev/src/agent-farm/cli.ts`:
  `afx workspace remove <workspace> [--yes] [--force]`.
- Documentation, mirrored in both trees:
  - `.claude/skills/afx/SKILL.md`, `.codex/skills/afx/SKILL.md` and their copies in
    `codev-skeleton/`;
  - `codev/resources/commands/agent-farm.md` and
    `codev-skeleton/resources/commands/agent-farm.md`.
  - They gain `afx manager`, `afx site` and `afx workspace setup|remove`.
  - `packages/codev/src/lib/shipped-skill-hashes.ts`, regenerated with
    `pnpm --filter @cluesmith/codev generate-skill-hashes`.
- Tests:
  - `__tests__/spec-2041-workspace-remove.test.ts` (temp trees for each refusal case; a mount
    point is simulated by an injected `lstat` where a real one cannot be made in a test);
  - `__tests__/spec-2041-purge-route.test.ts` (refuses while the directory exists or the
    workspace runs; purges every record kind once it is gone).

#### Deliverables

- [ ] `afx workspace remove` and the purge route, as the spec states.
- [ ] Command documentation in both trees, with regenerated skill hashes.

#### Acceptance Criteria

- [ ] Test 18.
- [ ] The purge route refuses a workspace whose directory still exists.
- [ ] Build passes; the full suite passes once.
- [ ] **Pull request 1 is opened**, with the Windows workflow dispatched on its branch
      (`suites=true`) and linked. The architect is told, and `porch done 2041 --pr N --branch
      builder/spir-2041` is run.
- [ ] Pull request 1's success criteria are checked by hand on an isolated test Tower with claude
      and codex. That covers setting up and tearing down a workspace through the Site Manager,
      and asking it about load and disk.

#### Test Plan

Unit tests on temporary trees and repositories: dirty, stashed, unpushed, detached, no remote,
not git, a submodule, and a builder worktree. A fault-injection test for part-way deletion. An
e2e test of setup → stop → remove `--yes` → gone from Recent and from every record table.

### Phase 9: The Site Manager pane

**Dependencies**: Phase 4 (state contract and routes). It is the first commit on
`builder/spir-2041-page`.

#### Objective

A self-contained left pane, built from `apps/web`, that shows the Site Manager's terminal and
its state and controls. Tower serves it, and the workspace dashboard is unchanged.

#### Files to Create / Modify

- `apps/web/src/components/Terminal.tsx`: an `allowImagePaste` prop (default `true`). No other
  change.
- `apps/web/src/pane/SiteManagerPane.tsx` and `apps/web/src/pane/main.tsx` (new):
  - states and controls per R1/R5, with Start, Stop and Restart through `/api/site-manager/*`;
  - the terminal at `<page directory>ws/terminal/<terminalId>`;
  - a live region for state changes;
  - `window.codevSiteManagerPane`.
- `apps/web/vite.pane.config.ts` (new): `outDir: dist/pane`, `emptyOutDir: false`, one entry,
  no code splitting, stable file names.
- `apps/web/package.json`: `build` becomes `tsc -b && vite build && vite build -c
  vite.pane.config.ts`. The dashboard's build empties `dist` first; the pane's build adds to it.
- `packages/codev/package.json`: `copy-dashboard` copies all of `apps/web/dist`, so the pane
  travels with it. The order is checked and left as it is.
- `packages/codev/src/agent-farm/__tests__/e2e/dashboard-terminals.test.ts`: its `npm pack`
  assertion also covers `dashboard-dist/pane/site-manager-pane.js`.
- `servers/tower-routes.ts`: a `GET /pane/` prefix branch beside `/workspace/`, serving only the
  two pane files from `dashboard-dist/pane/`, with no traversal.
- `utils/server-utils.ts`: `isPublicRoute` allows keyless GET of exactly
  `/pane/site-manager-pane.js` and `/pane/site-manager-pane.css`.
- Tests:
  - `apps/web/src/pane/__tests__/SiteManagerPane.test.tsx` (each state's view and controls;
    socket path from `/`, `/index.html` and `/t/x/`);
  - `apps/web` Terminal tests for the paste opt-out;
  - `__tests__/spec-2041-pane-route.test.ts`: a keyless GET of each pane file succeeds; a keyless
    GET of any other `/pane/` path, `/pane/../…` or a non-GET method is refused; the files are
    served with the right content types.

#### Deliverables

- [ ] The pane bundle, with a stable name and no `eval`, `new Function` or `data:` fonts.
- [ ] The `/pane/` route; with no pane built (a source checkout without a dashboard build) it
      returns 404, and phase 10's page handles that.
- [ ] The paste opt-out, with dashboard behaviour unchanged.

#### Acceptance Criteria

- [ ] The dashboard's existing tests pass unmodified.
- [ ] The pane's unit tests pass.
- [ ] A bundle scan finds no `eval`, `new Function` or `data:` fonts.
- [ ] The route refuses `../`.
- [ ] Build passes; the full suite passes once.

#### Test Plan

React component tests with a mocked `fetch` and socket. A route unit test. The pane is mounted on
a bare test page in Playwright to confirm it renders and connects to a stub Site Manager before
phase 10 hosts it.

### Phase 10: Two-pane landing page with machine tabs

**Dependencies**: Phase 6, Phase 9

#### Objective

The page the owner approved: the Site Manager on the left, and machine-level tabs (Home,
Machine) on the right.

#### Files to Create / Modify

- `packages/codev/templates/tower.html`:
  - **frame and panes:**
    - a two-column frame around today's `<main>`;
    - the left column mounts the pane;
    - a divider that is a labelled separator, moved by mouse or arrow keys, with its position in
      `localStorage`;
    - below 768 px, one pane at a time behind a labelled switch;
    - `?pane=manager` and `?pane=tabs`;
  - **tabs:**
    - a plain tab bar driven by a small registry array (`{ id, label, render, onShow, onHide }`),
      so a later tab is one entry;
    - **Home** is today's content, unchanged, plus a one-line machine summary that links to
      Machine;
    - **Machine** renders `/api/site`, polling every 10 s while it is shown and the document is
      visible;
    - the active tab is kept in `localStorage`, with Home as the fallback;
  - **status poll:** the existing 5 s `/api/status` poll calls
    `codevSiteManagerPane.update(state)`;
  - **pane assets:** a `<link>` to `pane/site-manager-pane.css` and a `<script>` to
    `pane/site-manager-pane.js`, both relative;
  - **pane missing:** if the pane's script fails to load (its stylesheet may 404 too, harmlessly), the left column says the pane is not
    built and gives `afx manager attach` as the way in. The right pane works fully, so a person
    who never uses the Site Manager loses nothing;
  - CSS for all of the above, in the page's own style.
- Existing landing-page tests: change only what a test needs to find the right pane.
- Tests (Playwright, `__tests__/e2e/`):
  - `spec-2041-two-pane.test.ts` (19, 21, 22, 23, 24, 24a, and the pane-missing case with the
    script blocked);
  - `spec-2041-machine-tab.test.ts` (19a, including a test-only third tab registered through the
    registry).

#### Deliverables

- [ ] The two-pane page, the tabs and the single-pane URL forms.
- [ ] Keyboard and assistive-technology behaviour as R5 states.

#### Acceptance Criteria

- [ ] Tests 19, 19a, 21, 22, 23, 24 and 24a.
- [ ] The 7 unit-test files and 4 Playwright files that cover today's page pass.
- [ ] Screenshots taken by Playwright, reviewed, and attached to the pull request: desktop,
      narrow, each pane state, and the Machine tab.
- [ ] Build passes; the full suite passes once.

#### Test Plan

Playwright against a test Tower with a stub Site Manager and two workspaces. The
accessibility-tree checks cover the tab list, the separator, the switch and the live region. The
off, failed and stopped states are driven through the test switch and `/api/site-manager/stop`.

### Phase 11: Cloud proxy and parity coverage

**Dependencies**: Phase 10

#### Objective

Prove the new page works behind Codev Cloud's proxy and that nothing on today's page was lost.
That completes pull request 2.

#### Files to Create / Modify

- `__tests__/e2e/spec-2041-proxy-prefix.test.ts`: the page served under `/t/<tower>/` through a
  local prefix stand-in (extending `helpers/stand-in-relay.ts` where it fits). It checks that
  every request the page makes is relative and succeeds, including `pane/…` and the terminal
  socket, and that none goes under `/__tower/`.
- `__tests__/e2e/spec-2041-parity.test.ts`: one check per parity-inventory action not already
  covered by the four existing Playwright files, plus test 25's URLs.
- `codev/resources/arch.md`:
  - Agent Farm Internals: machine scope, the Site Manager, the new routes and the pane;
  - Invariants: NULL `workspace_path` means machine scope.
- `codev/resources/arch-critical.md`: the existing `global.db` fact is revised in place to say
  that a NULL `workspace_path` is machine scope (the Site Manager), and that readers must filter
  or branch on it. No line is added, so the hot tier's cap holds.

#### Deliverables

- [ ] Proxy and parity tests.
- [ ] The architecture document updated.
- [ ] **Pull request 2 opened** after pull request 1 merges, on a branch based on `main`, with the
      Windows workflow dispatched and linked. The architect is asked for a check on cloud
      staging (the spec's constraint).

#### Acceptance Criteria

- [ ] Tests 20, 25 and 26.
- [ ] Every `gh pr checks` entry is green on the head that is reported.
- [ ] Build passes; the full suite passes once.

#### Test Plan

Playwright through the prefix stand-in. The parity checks drive each action and assert the API
call it makes, or the URL it opens.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| A reader missed by the phase 1 audit lists or kills the Site Manager | Medium | High | The audit greps every `FROM terminal_sessions` and `FROM mailbox`, with a test per reader. Phase 3's e2e tests run with a real machine-scope row through restart |
| A test launcher misses the switch and a real harness starts in CI | Medium | Medium | Conformance test over all test sources (phase 3); the default in shared helpers |
| The mailbox's 8 `workspace_path = ?` sites drift as code is added later | Medium | High | Machine-scope matching goes through one helper in `mailbox.ts`, and the phase 5 test greps for direct scope predicates |
| Harness checks block Tower (`spawnSync`) | High if reused as-is | High | The shared module is async only; it is run off the request path; test with a 10 s stub |
| Readiness misclassifies a real prompt | Medium | Medium | Recorded real screens as fixtures; grace figure from measurement |
| The pane's styles or globals clash with `tower.html`'s | Medium | Medium | Self-contained bundle, CSS scoped to the pane's root, one global (`codevSiteManagerPane`); Playwright checks today's page behaviour |
| Pull request 2 waits on pull request 1's merge | Medium | Low | The branch is cut from `main` after the merge, as the role prescribes; if phase 8 ends first, the architect decides whether to wait or stack |
| The Site Manager is listed as a workspace through the in-memory map | Medium | High | Its handle lives in `site-manager.ts`, never in `workspaceTerminals`; phase 3 asserts it |
| The pane is missing from the package (`copy-dashboard` runs `rm -rf dashboard-dist`) | Medium | Medium | The pane is built into `apps/web/dist/pane/` after the dashboard; the `npm pack` assertion covers it |
| Purge runs before the directory is gone | Low | High | The purge route checks the directory's absence itself and refuses otherwise |
| The pane's script 401s locally but passes through the proxy (the tunnel stamps the key) | High without the carve-out | High | Keyless GET allowed for exactly the two pane files; a local, keyless route test in phase 9 |
| A non-SQL enumeration (tunnel metadata, `/api/terminals`) reports the Site Manager with an empty workspace | Medium | Medium | Audited in phase 1, excluded in phase 3, asserted before and after a restart |
| Machine load during test runs | Medium | Medium | Targeted runs while working; full suite once per phase, only below load 12 |

## Documentation Updates

- `codev-skeleton/roles/site-manager.md`: new, phase 3. The skeleton only; no `codev/roles` copy.
- The afx skill files (`.claude/` and `.codex/`, in both trees, with regenerated skill hashes) and
  `resources/commands/agent-farm.md` in both trees: phase 8.
- `codev/resources/arch.md` and the hot tier's `arch-critical.md` (one fact revised in place):
  phase 11. Lessons are routed at review time.
- No README change; CLAUDE.md and AGENTS.md are unchanged.
