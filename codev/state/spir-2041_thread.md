# spir-2041 thread — Site Manager + two-pane Tower landing page

## 2026-12-01 — Specify

- Architect (main) brief beside the issue: the issue is the whole brief (owner → Codev Cloud
  architect → main); no added scope; the five open points are answered in the spec with a
  recommendation each, owner decides at spec-approval. Machine care: quota and load tight, full
  suite at most once per phase and not above load 12, never restart/stop the live Tower (prove
  restarts in tests and the two-Tower harness), UI verified with Playwright.
- Verified the issue's "what exists today" against `main` before drafting. Holds, with these
  corrections/additions now recorded in the spec's Current State:
  - Husk sweep's "registered" set is `terminal_sessions.shellper_pid` — a Site Manager kept in a
    table of its own would be reaped as a husk unless the sweep also learned that table. Weighs
    toward a nullable `workspace_path` row.
  - Only five non-migration queries read `terminal_sessions` whole-table; everything else is
    `WHERE workspace_path = ?` / `WHERE id = ?`, which never match NULL.
  - `codev update` refreshes a workspace's framework files; it does not update the installed
    package.
  - Only the Claude harness can resume a conversation; a Tower restart does not need it (shellpers
    survive the restart).
  - opencode has no render-gate profile, so mail to an opencode agent holds `no-profile` today.
  - Today's landing page is covered by 7 unit-test files that read `tower.html` and 4 Playwright
    e2e files; all must carry over.

### Spec review, iteration 1 (codex REQUEST_CHANGES, claude COMMENT)

Both verified against code before folding in. Changes:
- Address contract is more than the parser: `completeAddress` would turn `manager` into
  `codev:manager`; `tryFormatAddress` throws for a Tower with no workspace. Spec now adds a third
  agent kind `site-manager` and covers parse/complete/format/compare.
- Address book: `AddressBookAgent.kind` is a closed union; the response gains an additive
  machine-scope slot instead.
- #1224 session holder proves "our own shellper" by cwd + `CODEV_ARCHITECT_NAME`; the Site Manager
  needs a machine-scope analogue for safe resume. Added.
- Removal: records purged after the tree is gone, held mail dismissed, symlink/realpath/nesting
  refusals, "unpushed" defined from local remote-tracking refs (no fetch), re-check at deletion,
  partial failure keeps records. Setup failure recovery defined.
- Landing-page stale/malformed remembered tabs handled.
- Test-helper Towers never start a real-harness Site Manager (requirement, not mitigation).
- Disk volumes deduplicated by `stat().dev`. `afx machine` renamed `afx site` (and `/api/site`)
  so it is not confused with `afx manager`.
- Delivery split into two PRs, success criteria grouped per PR.

### Owner review at spec-approval (via main, 2026-12-02) — changes, not approval

Owner: "It should have a directory it runs in. Why three? Shouldn't it be the agent on the lhs
and then the different displays on the rhs on the tower page? It should start automatically."
- Two panes always; open point 3's "collapse the Site Manager to a rail" withdrawn. Embedded
  dashboards use `?embedded=1`, selecting the dashboard's existing single-pane layout at any
  width (architect's proposal). Checked against App.tsx: the layout is chosen by a width media
  query (the iframe's width when embedded), so the flag is needed. Three gaps closed inside that
  layout in embedded mode: Work is first and selected today (architect must be), the layout has
  no header (held-mail indicator lost), and a sibling architect's close skips the Spec 786
  remove confirmation. Terminal's virtual keyboard keys on window width, so unaffected.
- Starts automatically in both PRs (main's off-in-PR-1 suggestion withdrawn). PR 1 handles the
  harness folder-trust prompt with a *waiting for an answer* state: Tower watches for the first
  ready prompt using the render gate's screen classification; afx status / afx manager status give
  the remedy (afx manager attach); one notification, which today's tower.html already shows.
- Directory and the two-sentence shape now lead the spec.

### Spec review, iteration 2 (both REQUEST_CHANGES), run by hand at main's direction

Porch has no re-review path while a gate is pending (`rollback` to the current phase is refused),
so porch's own two consult commands were run by hand with iter2 output names.
- claude: embedded iframes each hold their own SSE stream (verified `useSSE.ts`; HTTP/1.1 6/origin)
  → only the active workspace tab is live, switching reloads it. Mailbox queries are all
  `workspace_path = ?` (verified) → every mailbox path must match machine scope explicitly;
  silent held-forever mail is now a risk row and a test. R6 "same assertions" impossible for
  source-regex tests → behaviour parity list. "Waiting for an answer" renamed *not ready* (clashes
  with Spec 1595 "Waiting on input"); launch-scoped; grace tuned on cold-boot times.
- codex: setup destination must not exist and derived names are constrained; contracts' fields
  and state enum named, unreadable metrics `null` + reason, agents are live; removal defines
  "running" and never assumes stop left nothing; keyboard/assistive-technology requirements.
- main (2026-12-02) endorsed running porch's two consult commands by hand at the pending gate and
  asked that the review file say so. TODO for codev/reviews/2041-…: record it, and that porch has
  no re-review path while a gate is pending (candidate porch improvement).

### Owner review 2 (via main, 2026-12-02): no workspace inside the page

Owner: "A list of workspaces go on the right and if the user clicks on the appropriate link it
opens a new workspace in another tab (or local)". Right pane = today's page + machine panel;
workspace links open where they do today; dashboard app untouched. Removed: workspace tabs,
iframes, ?embedded=1, active-tab-only, remembered tabs, open point 3. Open point 2 re-checked:
now recommend keeping tower.html as the page and mounting a small Site Manager pane built from
apps/web (reusing Terminal) into its left column — no 2,300-line port, all 11 landing-page test
files stay valid. Frame-hosting today's page (option C) rejected: logout and cloud sign-in
navigate `window.location`, notification permission from a frame, Playwright would need frames.
Spec 940 → ~850 lines.
- Iteration 3 review (both REQUEST_CHANGES, run by hand again): caught that my open-point-1
  rationale was wrong — the startup reconcile would kill a NULL-workspace row on every Tower start
  (existsSync), so it and both reconnect-restart paths need machine-scope branches. Also: setup
  source allowlist (ext:: RCE), home dir follows CODEV_AGENT_FARM_DIR, terminalId in contract,
  /index.html socket path, Terminal opt-out for paste/file-open (workspace dashboard unchanged),
  mount-point/junction refusal on removal, heading order fixed.

### Owner addition on the third version (via main, 2026-12-02)

"There might be other tabs that are related to the whole machine as well: system load, memory
usage, disk usage etc." Right pane now has tabs, all machine-level, never a workspace: Home
(today's page, keeping a one-line machine summary linking to Machine) and Machine (`/api/site`),
replacing the small machine panel. Plain tab bar inside tower.html's right column, extensible
for later machine tabs; active tab remembered per browser, Home the fallback.

### Spec approved (owner via main, 2026-12-02), iteration 4 folded in

Owner: "main-85 approved. No need for me to review if the changes address the concern i raised."
Condition from main: fold in the running consult round; stop if any point changes the approved
shape. None did. Iteration 4 (codex REQUEST_CHANGES, claude COMMENT): lifecycle controls per
state, idempotent start/stop, configured-off with a live persisted session (stop it, keep
identity), root-level static route for the pane bundle (none exists today), image paste is the
only Terminal opt-out (onFileOpen already optional), not-ready named in held-mail notices, Machine
tab 10 s refresh, Windows volumes in test 8. Architect additions taken: repository per workspace
(userinfo stripped), Codev version, harness installed/signed-in via doctor's checks moved into a
shared module (they are spawnSync with 10 s timeouts today, so Tower runs them off the request
path, cached ≤10 min); ?pane=manager / ?pane=tabs single-pane URL forms (a flag, so in).

### Plan, iteration 1 (2026-12-02)

Plan written: 10 phases → after review 11 (phase 7 split into setup / removal). PR 1 = phases
1–8, PR 2 = phases 9–11 on builder/spir-2041-page cut from origin/main after PR 1 merges (role's
sequential-PR rule; architect decides if phase 8 ends before the merge). Review catches worth
remembering: getAllKnownWorkspacePaths also lists workspaceTerminals keys (so the SM handle must
live outside that map); copy-dashboard does `rm -rf dashboard-dist` (pane built into
apps/web/dist/pane/ after the dashboard build); editing afx SKILL.md needs regenerated
shipped-skill-hashes; peer sender/receiver treat any non-architect kind as an id (new kind must be
refused explicitly); doctor() is already async so the shared harness checks are async-only.
- Plan iteration 2 (codex REQUEST_CHANGES, claude COMMENT) folded in: shared contracts in
  packages/types + typed sdk client methods; harness-check refresher wired into tower-server
  start/shutdown; /pane/ needs a keyless isPublicRoute carve-out (a <script> tag can't send the
  key; the tunnel stamps it, so only a local test catches it); tunnel metadata and /api/terminals
  leave the Site Manager out; Tower's claude check roots at homedir, not cwd; arch-critical's
  global.db fact revised in place in phase 11. Plan at plan-approval gate (2026-12-02).

### Implement — phase 1, machine scope in the database (2026-12-02)

Plan approved by the owner (main-86, relayed by main). Migration v22: `terminal_sessions` and
`mailbox` rebuilt with a nullable `workspace_path`; type `site-manager`; CHECKs (a terminal is
machine scope exactly when it is the Site Manager's; machine-scope mail only to `manager`); the
one-row `site_manager` table. Fresh schema shares the column constants with the migration, and
the v22 test compares table info, stored definition and indexes against a fresh install.

**Reader audit** (for phase 5's mailbox audit and the review). Every whole-table reader of
either table, and what it now does with a NULL `workspace_path`:

| Reader | Treatment |
|---|---|
| `tower-terminals.ts` reconcile (`SELECT *`) | set aside before both passes: never probed, killed, swept, registered |
| `tower-terminals.ts` `getTerminalSessionsForWorkspace` | scoped by `= ?`; narrowed by `isWorkspaceSession` |
| `tower-instances.ts` `getAllKnownWorkspacePaths` (+ `getKnownWorkspacePaths`, `getInstances`) | `IS NOT NULL` |
| `commands/whoami.ts` running list | `IS NOT NULL` |
| `db/canonicalize-workspace-paths.ts` `distinctStoredPaths` | `IS NOT NULL` (machine scope is not a path) |
| `lib/builder-lookup.ts`, `commands/attach.ts`, `lib/builder-activity.ts` | scoped by `= ?` and type; safe, unchanged |
| `shellper-husk-sweep.ts` | pid-only; safe, unchanged |
| `tower-terminals.ts` worktree prune (`LIKE '%.builders%'`) | NULL never matches; safe |
| `mailbox.ts` `listHeld()` whole table → `/api/inbox`, `afx inbox` | projected with `workspacePath: null`; CLI shows `(machine)` |
| `mailbox-delivery.ts` tick (`listHeld`), escalation (`findEscalatable`), owner notice (`findStarvingAgents`) | machine-scope rows skipped until phase 5 wires them |
| `broadcastForRow` / `MessageFrame.to.project` | optional; absent for machine scope |
| `peer/receiver.ts` `remoteMailAllowed` | machine scope refused: no grant covers it |
| inbox release route | throws if a machine-scope row is ever held for release (remote mail never is) |
| tower-routes rename | 403 for a machine-scope row, as for any non-shell |
| `mailbox.ts` counts, purge, `getById` | no workspace use; safe |

Not SQL, audited for phase 3: `workspaceTerminals` keys, `tower-tunnel.ts` metadata, `GET
/api/terminals`. Also for phase 3: the #341 orphan sweep (`killOrphanedShellpers`, after
reconcile in `tower-server.ts`) kills any shellper not in the session manager unless its socket
answers. A set-aside Site Manager survives on that probe today, but phase 3 should reconnect the
Site Manager before the sweep rather than lean on it.

Test note: two v21 tests in `peer-storage-migration.test.ts` run the chain to the current
version, so they now name v22's log line and its one added mailbox CHECK explicitly. Two source
guards moved with the code: `send-architect-identity.test.ts` pins version 22, and
`bugfix-506-annotator-worktree-cwd.test.ts` finds `cwd TEXT` in `TERMINAL_SESSIONS_COLUMNS`. The
reader tests were mutation-checked: removing any of the four filters fails its test. Full suite
once (load ~4): 11434 passed, 2 failed (those two guards, since fixed and re-run).
- Phase 1 review (codex APPROVE, claude APPROVE with optional points). Taken: the three
  machine-scope skips in mailbox-delivery now say phase 5 must wire them (R4), since phase 5's
  grep check would not catch a `continue`; the inbox release checks machine scope before it
  writes; a test pins the Site Manager's shellper in the husk sweep's registered set. Carried:
  **phase 2** makes the mailbox CHECK's `'manager'` come from the same constant as the address
  token, so the SQL and the enqueue path cannot drift; **phase 3** reconnects the Site Manager
  before the #341 orphan sweep.

## Phase 2: address grammar, reservation and identity

- **Grammar.** `manager` on its own is `{ kind: 'site-manager' }`, and `afx://[owner@]tower/manager`
  is the one remote address with no workspace. When `manager` is qualified it stays what it was:
  `manager:architect` is a workspace, and `codev:manager` is an id. Before a colon on another
  Tower (`afx://t/manager:architect`) it is RESERVED_WORKSPACE. The word is
  `SITE_MANAGER_ADDRESS` in `@cluesmith/codev-sdk/address`. The mailbox CHECK now builds its SQL
  from that same constant, which closes phase 1's carried point.
- **Types.** `AddressAgent` gains `{ kind: 'site-manager'; workspace?: never }`, which has no name.
  Every `.name` read became a compile error until it was narrowed; that is how the consumers were
  found. The new `WorkspaceAgentAddress` (`architect | id`) types the paths that only make sense
  inside a workspace: `ownAddress`, `registeredAgentIn`, `senderAgent`, `CrossWorkspaceOrigin`
  and `remoteAddressOf`. The address-book slot `AddressBookResponse.siteManager?` is added as a
  type only; **phase 5 fills it**.
- **Reservation.** `manager` is refused, with the reason named, as:
  - a workspace name (it is in `RESERVED_WORKSPACE_NAMES`);
  - an architect name (`validateArchitectName`, the CLI and Tower's `addArchitect`);
  - a builder or shell id (`agentIdReservationError`, in `POST /api/terminals` and
    `upsertBuilder`).
  A directory called `manager`, and an explicit name set before the reservation, still resolve
  in the workspace position.
- **whoami.** The order is:
  1. Conflicts first: `CODEV_SITE_MANAGER` set to anything but `1`, or set together with
     `CODEV_ARCHITECT_NAME`, is an error.
  2. Builder worktree.
  3. `CODEV_SITE_MANAGER=1` gives `site-manager` / `manager`, with no workspace line.
  4. Architect.
  5. Today's refusal, word for word.

  The constant is in `utils/site-manager-identity.ts`, for **phase 3**'s Tower injection,
  which must also clear `CODEV_ARCHITECT_NAME` in that terminal. `vitest-setup.ts` deletes it
  as it does the builder variable.
- **Interim refusals, which phase 5 replaces with delivery:**
  - `resolveTarget` and `resolveAgentInRegistry` answer NOT_FOUND "The Site Manager
    (`manager`) cannot be reached on this Tower yet."
  - `codev:manager` gets a not-found message that says the Site Manager belongs to no
    workspace.
  - `senderAgent('manager')` returns null, so **phase 5 must give the Site Manager's own sends
    a frame and a reply route**.
  - `localAddressOnlyMessage` is unchanged.
- **Peer seams.** No contract revision.
  - Outbound: the sender refuses `afx://<other>/manager` at check 0, after the self-name check,
    with reason `address`, before any lookup or row. `afx://<self>/manager` comes back as local.
  - Inbound: step 12 refuses a payload `to: { kind: 'site-manager' }` as `not-addressable`, an
    existing receiver reason, after the malformed, expiry and size checks. With any extra key it
    is malformed.
  - Grants: `afx peer grant <t> manager` is NOT_GRANTABLE and says why, rather than "names no
    workspace". Found by sweeping every `parseAddress` caller. The outbox and the late-end
    notice can never hold the kind.
- **Tests.**
  - Shared fixture rows: parse, format and errors.
  - `sdk/address-site-manager.test.ts`, plus a named Site Manager case in both conformance
    suites.
  - `spec-2041-whoami` (test 9), `spec-2041-reservation` (test 11) and `spec-2041-peer-seam`.
  - Route cases in `tower-routes.test.ts` and an add-architect case in
    `tower-instances.test.ts`.
  - `tower-routes.test.ts` had pinned the malformed-address shape text; it now ends
    "... or manager".
- **Checks.** The full suite ran once (load about 9.5): 11502 passed, 116 skipped, 0 failed.
  Porch's own build and tests checks also passed (build 18s, tests 262s).
- **Phase 2 review.** Codex APPROVE with no issues. Claude APPROVE with four non-blocking notes.
  - Taken:
    - The suite result is now recorded here.
    - A route test pins the legacy path: a shell given the id `manager` before the reservation
      is still reached as `codev-cloud:manager`. A send from it still delivers, with no sender
      address in the frame.
  - Carried:
    - **Phase 5** extends the `AddressBookResponse.siteManager` *type* with the spec's `state`
      (`SiteManagerState` arrives in phase 4), not only the wiring.
    - `handleInboxRelease` throws (500) on a machine-scope row instead of a structured 409. That
      path is unreachable by design (remote mail is never machine scope), so it is left as is.

## Phase 3 — the Site Manager session (2026-12-01)

- **What landed.** `servers/site-manager.ts` owns the Site Manager's session. It starts with
  Tower in machine scope, in `<agent-farm dir>/site-manager/`, with the role written there on
  every launch. Its command and harness come from the machine config only (`loadMachineConfig`:
  the global and user layers, never a project's or a workspace-local one):
  `shell.siteManager` → `shell.architect` → the default, and `shell.siteManagerHarness` →
  `shell.architectHarness` → detection. The role resolves from `~/.codev/roles/` and then the
  package skeleton, never through the workspace resolver. The new role prompt is
  `codev-skeleton/roles/site-manager.md`; there is no copy under `codev/roles/`.
- **Launch mirrors the architects'.** A stored conversation is resumed only when the harness
  owns it, and then with no role injection and with a precomputed fresh fallback for the
  crash-loop guard. A new id is minted for a held or unowned one, and `CODEV_SKIP_RESUME=1`
  forces fresh. A clean exit reruns fresh (#1264). The #1224 holder reconcile has a
  machine-scope identity: a shellper is the Site Manager's own when it is `shellper-main.js`
  with `CODEV_SITE_MANAGER=1` and its cwd is the home.
- **Where reconnect sits.** The startup reconcile hands the machine-scope rows it sets aside
  to the module through an injected hook (`adoptMachineScopeSessions`, so there is no import
  cycle). They are reconnected there, before the #341 orphan sweep. A fresh spawn waits until
  after `markBootComplete()` and is fire-and-forget, so an un-aged sweep never sees a
  just-spawned shellper, and a slow or failing Site Manager never delays Tower.
- **Rules I added beyond the plan:**
  - Configured off, a live persisted Site Manager is stopped and its row removed. The identity
    record is kept.
  - Settings that cannot be read (a malformed config or a retired harness) still reconnect a
    live Site Manager, without an auto-restart. It is never killed on uncertainty.
  - A second live row is stopped: there is one Site Manager.
  - A persisted Site Manager whose process is alive but cannot be reached is never started
    twice. It reports *failed* with the shellper pid.
  - The command is checked on PATH (`findOnHostPath`) before spawning, so a missing harness
    fails with its reason instead of crash-looping.
  - Under a test runner, Tower refuses to start a real harness unless it is given a stub.
  - `sanitizeAgentEnv` strips `CODEV_SITE_MANAGER`. A Tower started from the Site Manager's own
    shell must not make every terminal it spawns the Site Manager.
- **Never workspace-shaped.**
  - Its terminal handle is held in the module, never in `workspaceTerminals`.
  - `GET /api/terminals` and the tunnel's metadata skip it (`isSiteManagerTerminal`).
  - The phase 1 readers already left the machine-scope row out of every workspace listing.
- **The off switch, everywhere a Tower is started outside the product:**
  - `startTower` (off before `...extraEnv`) and so `two-towers` (which takes an opt-in stub per
    Tower, and ends that stub's shellper at teardown);
  - the three Playwright configs' `webServer.env`. Deviation: the plan named
    `e2e/global-setup.ts`, but Playwright starts the webServer before globalSetup, and
    global-setup only calls the API.
  - the four direct e2e spawners and the three Windows tests;
  - five evidence scripts, the VS Code cockpit harness and `scripts/windows-probe.mjs`. These
    run outside vitest, so without the switch they would start a real Claude Site Manager.
  - `spec-2041-test-tower-switch.test.ts` finds 18 launchers and fails on any that neither sets
    the switch off nor gives a stub.
- **States now:** running, stopped, off and failed. Phase 4 adds starting and not-ready, the
  routes, `afx manager` and the status contract.
- **Tests:**
  - `spec-2041-site-manager-config` (the fallback chains, machine config only, the switch, the
    test-runner guard, the role, the environment). It caught a real bug: the validator returned
    early when there was no `siteManager` section, so a malformed `shell.siteManager` was
    accepted. Fixed.
  - `spec-2041-session-holder` (test 15b).
  - `spec-2041-site-manager-session.e2e` (tests 1, 2, 3, 4-off, 5 and 6 on a test Tower, plus
    test 2 and the tunnel metadata in the two-Tower harness), with the stub
    `helpers/site-manager-stub.mjs`.
  - `spec-2041-site-manager.windows` (test 8's first half; it runs on the Windows workflow).
- **Finding: the startup husk sweep raced a fresh spawn.** `tower-server.ts` awaited
  `runHuskSweep()` right after `markBootComplete()`, while the Site Manager's fire-and-forget
  spawn was in flight. A just-spawned shellper is briefly unregistered and childless, so only
  the husk grace (one hour by default) kept it safe. An e2e run with
  `SHELLPER_HUSK_GRACE_MS=0` had its Site Manager shellper reaped before it reported its info
  ("Invalid shellper info JSON"). Fixed in the review round below. An architect launched on
  demand keeps the same exposure to the hourly sweep; that is pre-existing and left as is.
- **Checks.** The full unit suite ran once, as porch's tests check (258 s, passed), with the
  build (17 s). The new e2e file passes 8 of 8, and `tower-reconnect.e2e` passes. The `/tmp`
  residue check is clean.
- **The on-the-fly reconnect path has no Site Manager branch, on purpose.** The plan said "the
  same branch in the on-the-fly reconnect path". That path is workspace-keyed
  (`getTerminalSessionsForWorkspace`, `WHERE workspace_path = ?`), so a machine-scope row never
  enters it. The case "the reconcile could not reach it" is covered by `startOnce` adopting any
  leftover row before it spawns.
- **Phase 3 review (iteration 1).**
  - Codex: REQUEST_CHANGES with two issues. Both are fixed.
  - Claude: APPROVE with five non-blocking notes. Taken: 1, 2, 3 and 4. Note 5 is carried to
    phase 4.
  - Changes made:
    - The Site Manager now starts after the startup husk sweep (both reviewers). The e2e Tower
      runs with `SHELLPER_HUSK_GRACE_MS=0` again, so the Site Manager starting at all proves
      the order.
    - A spawn that fails after its shellper started is rolled back: the shellper session is
      ended, and its terminal and row are dropped (Codex). `spec-2041-site-manager-spawn.test.ts`
      injects a failing replay and a failing row save, and shows that the next start makes the
      one Site Manager.
    - The reconnect path recreates a missing home (`ensureSiteManagerHome`), so a reconnected
      Site Manager keeps its auto-restart (Claude).
    - The conformance check accepts the assignment form too (Claude).
  - **Carried to phase 4, then settled in iteration 2.** `isSiteManagerTerminal` followed
    `_live`, so a `stop` could have shown the terminal in the listings in between. See below.
- **Phase 3 review (iteration 2).** Codex and Claude both APPROVE. Claude left five
  non-blocking notes. Three are fixed in place after the approval, one is deliberately left
  as is, and one goes to phase 4:
  - Fixed (1): listings leave out every terminal that has been the Site Manager's, not just
    the live one. The terminal manager keeps an exited terminal for 30 s after `_live` clears,
    so the old check would have listed a dead Site Manager with an empty workspace. A set of
    its terminal ids replaces the `_live` test. Terminal ids are never reused, so this is safe.
    It also settles the phase 4 `stop` ordering. A unit test fires the exit and checks the
    terminal stays out.
  - Fixed (3): the reconnect path recreates the home only when it keeps the Site Manager,
    not when it is configured off.
  - Fixed (5): a test that `CODEV_SKIP_RESUME=1` forces a fresh conversation, as it does for
    architects.
  - Left as is (2): the reconnect commits even when `getSession` returns null. It does so
    right after `createSessionRaw` with the same id, which cannot return null in practice, and
    the workspace reconcile does the same (`if (ptySession)`, then saves the row).
  - Phase 4 (4): `setStatus` carries the harness into *off* and *failed*. Phase 4 owns the
    status contract and settles it there.

## Phase 4 — Lifecycle states and controls (2026-12-02)

- **What landed.**
  - The states `starting | running | not-ready | stopped | off | failed`, carrying `reason`,
    `readinessKnown`, `since` and `terminalId` (`packages/types/src/site-manager.ts`).
  - The readiness watch reads the render gate's own classifier: every 1 s, and every 5 s once
    past the 45 s grace. The not-ready notification goes out once per launch.
  - Start, stop and restart are serialised and idempotent.
  - Routes: `GET /api/site-manager` and `POST /api/site-manager/{start,stop,restart}`, plus
    `siteManager` in `/api/status`.
  - The sdk gains `getSiteManager()` and `siteManagerAction()`.
  - CLI: `afx manager start|stop|restart|status [--json]|attach`. `afx status` shows the Site
    Manager under the Tower, with its reason.
- **Architect's ruling (08:36): unknown is not not-ready.**
  - A screen the classifier cannot read (`no-region-end`, or a classifier failure) is
    *running, readiness not known*, with the classifier's reason and no notification.
  - *Not ready* is kept for a readable screen that is not a ready prompt past the grace.
  - #1858 stays its own BUGFIX. The spec's states were amended in the same commit.
- **Measurements and the grace period.** Full detail is in
  `codev/evidence/2041-site-manager-readiness/README.md`, with the fixtures beside the test.
  - claude reaches a clean prompt in 407/412/408 ms; its trust screen draws in ≈203 ms.
  - codex 0.167 draws its composer in 410/412/411 ms.
  - The 45 s grace holds with a wide margin. A first launch after boot, with cold caches, was
    not measured.
- **Findings for the review.**
  - codex 0.167 shows no folder-trust prompt in a fresh non-git directory.
  - codex's "Update available" launch dialog classifies `no-region-end` at 80x24, 110x32 and
    120x36, so it reads unknown. Its `›` is also the dialog's selection cursor.
- **INCIDENT (08:55), my doing: the machine's global codex was upgraded.**
  - What happened: during the manual codex check on an isolated test Tower (port 57241, never
    the live one), my PTY driver waited for a line starting `›`. That matched the update
    dialog's selected option, "› 1. Update now", rather than codex's composer. The driver then
    typed text and Enter, which chose "Update now". codex ran
    `npm install -g @openai/codex`, moving 0.167.0 to 0.173.0.
  - I told the architect at once. On their order I stopped the codex Site Manager and
    reinstalled 0.167.0 (`npm install -g @openai/codex@0.167.0`, prefix `/opt/homebrew`).
    `codex --version` and the package's `package.json` both read 0.167.0.
  - **A second movement, found while checking.** codex's own managed app-server daemon
    (`~/.codex/packages/app-server-daemon`) has a self-updater. Its loop started at 00:35:34
    local, the moment my first codex capture launched codex, and at 00:40:41 it moved the
    daemon from 0.169.0 to 0.173.0. I reported it. The architect is taking it up with the
    owner; I am not to touch anything under the codex home.
  - Rules from the architect, standing:
    - (1) a driver sends no key to a screen it has not positively identified;
    - (2) NO codex launches until the architect says so. The codex half of the verification
      moves to the end of PR 1, after asking.
  - The driver (`scratchpad drive.mjs`, not committed) now has no free-form typing at all.
    Every key-sending step positively identifies its screen first:
    - claude: the classifier reads it clean; codex: `no-region-end` with the composer line
      exactly the empty placeholder and no dialog on screen;
    - the trust and permission dialogs are matched by their exact text;
    - Enter is sent only after the typed text is confirmed in the composer.
- **The update-check setting cannot be proven, so no launch argument was added** (architect's
  ruling).
  - A/B on 0.167.0 at 80x24, nothing typed: without `-c check_for_update_on_startup=false` the
    dialog showed 2/2; with it, also 2/2.
  - At 00:40:47 the identical command had shown no dialog 3/3, which is why I first thought the
    setting worked.
  - The dialog stays pinned as unknown by `codex-update.unreadable.txt`, never typed into. It
    is a known limit beside #1858. Tower-started codex architects and builders meet the same
    dialog: its own issue.
- **Resize desync: measured, then fixed here (architect's ruling).**
  - Cause: `afx attach` and `afx manager attach` sent RESIZE straight to the shellper
    (`shellper-process.ts` `handleResize`), so Tower's mirror kept the old size.
  - Readiness, on the remedy path, did not misread. Isolated Tower, claude: not ready at 15 s,
    then attached from 120x36 and answered the trust prompt. Tower read *running* 10 s later;
    the idle prompt still classifies clean in the 80x24 mirror.
  - The mail gate did misread. Real claude with two mirrors, one following the resize and one
    stale: both clean at idle; after one turn, following clean, stale `busy:no-region-end`
    (4/4 samples).
  - Fix: both attach paths resize through Tower's `POST /api/terminals/:id/resize`
    (`PtySession.resize`, #1482). Tower not running: the shellper is resized directly, said
    once. Tower refusing: the error is printed once, and the shellper is not resized behind
    Tower's back.
  - Tests: `spec-2041-attach-resize.test.ts`, plus an e2e attach from a 120x36 PTY that sees
    Tower's terminal follow. A client that still resizes a shellper directly is the follow-up
    issue, to be written up in the review.
- **Verified on claude 2.1.334** (isolated Tower, fresh home):
  - start, then the trust prompt, then *not ready* with the warning;
  - `afx manager attach`, answering the trust prompt, then *running*;
  - whoami inside the Site Manager gave `type: site-manager / name: manager / address: manager`;
  - `afx manager restart` reached *running* in about 1 s;
  - a Tower restart reconnected the same terminal, *running* at once.
- **Verified on codex 0.167.0 before the stop order:** start (unknown, `no-region-end`),
  idempotent start, restart, and reconnect of the same shellper. Attach and whoami on codex
  remain for the end of PR 1, with the architect's go-ahead.
- **Deviations.**
  - A reconnect re-watches readiness as a launch, because Tower keeps no readiness across a
    restart.
  - The action routes answer 200 even for a failed start; the state says why.
  - The plan says sampling stops once running. It does once the prompt is read; a screen read
    as unknown keeps being sampled every 5 s, so a codex Site Manager whose update dialog clears
    turns to readiness known instead of staying unknown for Tower's life. (claude's review note.)

### Phase 4 consultation, iteration 1 (codex REQUEST_CHANGES, claude APPROVE)

- The codex lane ran as in phases 1 to 3 (bundled codex in exec mode, 106 s), with no auth
  failure and no difference after the global codex update. The architect ruled that lane stays
  allowed; interactive codex launches and the Codex home stay off limits.
- codex 1, **fixed**: readiness was watched only for Tower's own launches. When the shellper
  relaunched an exited harness, the state stayed *running* even if the new harness stopped at a
  trust or sign-in prompt. That was my declared deviation; the spec's "after each launch" says
  otherwise. Now `session-restart` and `session-fresh-restart` for the Site Manager's session
  start a new watch, with its own grace period and notification. Readings count only once the
  terminal has drawn after the relaunch, so the exited harness's last ready screen is never
  read as the new launch's prompt. Four in-process tests, and an e2e: the stub crashes, its
  shellper relaunches it onto a trust screen, and Tower reports *not ready* with one new
  notification, then *running* once it is answered. The spec's launch-scoped bullet names
  relaunches.
- codex 2, **fixed**: with Tower down, `afx manager attach` failed at its status call, so it
  could not attach to a Site Manager whose shellper outlives Tower, as `afx attach` can for a
  builder. It now reads the recorded session from global.db when the connection is refused,
  and only then (the sdk marks `notRunning`; a timeout still fails). It says so, and its
  resizes go direct. More than one recorded session is refused. E2e: Tower stopped, attach,
  resize, detach, Tower restarted and reconnected. Spec amended.
- codex 3, **not changed, answered**: "cold start not measured". The plan defines the
  measurement as "claude and codex cold starts in a fresh directory", and that was measured:
  about 0.41 s each against a 45 s grace. A first launch after a reboot with cold disk caches
  would need the owner's machine rebooted and, for codex, a codex launch, both off limits now.
  The thread and evidence README say plainly it was not measured. A boot-cold launch being 100
  times slower would still be inside the grace. claude's review read the deliverable as met.
- claude 3, **fixed**: `afx attach` treated Tower's 404 (it holds no such session, as with a
  stale terminal id) as a refusal and never resized. A 404 means Tower holds no mirror to keep
  in step, so the session is now resized directly with one line, as when Tower is down. The
  outcome type is `'resized' | { direct } | { refused }`; unit tests cover both direct reasons.
- claude 1, for the review: a Site Manager reconnected mid-turn for more than 45 s after a Tower
  restart can be reported *not ready*, with the folder-trust wording, until the turn ends.
- claude 4, for the review: the attach client's warn and error lines print after raw mode,
  among the harness's screen; and `stopped` with "Tower has not started it yet" shows during
  Tower's boot.

### Phase 4 consultation, iteration 2 (codex APPROVE, claude COMMENT)

- codex approved with no issues (99 s; no sign-in failure, the same behaviour as before).
- claude 1, **fixed**: a race in the relaunch guard. The baseline was taken at
  `session-restart`. In the same exit dispatch the terminal then draws its
  "[Process exited — restarting...]" notice, which moves its last-output time. Across a
  millisecond boundary, the next reading took the exited harness's last ready screen as the new
  launch's prompt.
  - The baseline is now taken on `setImmediate`, after that dispatch, and every reading is
    stale until then.
  - The new test moves the clock 1 ms and bumps the last-output time after the event. It failed
    against the old baseline and passes now.
- claude 2, **not a defect**: it said `stopOnce`'s `deleteTerminalSession` is unguarded. That
  function (tower-terminals.ts) catches and logs its own errors, so `siteManagerAction` still
  never throws.
- claude 3, PR 2's page: the landing page uses the SSE `type` as its toast class, so the not-ready
  toast gets an unknown class, as `mailbox-escalation` already does.

## Phase 5: mail to and from the Site Manager

What changed:
- **The machine scope through the mailbox.** `MailScope = string | null` runs through
  `db/mailbox.ts` and the delivery layer. Every query that selects or updates by scope uses
  one `SCOPE_MATCH = 'workspace_path IS ?'`, null-safe and still indexed: eight sites.
  - Two queries are new. `findHeldSenders` groups a scope's held mail by sender.
    `dismissHeldWithKeyPrefix` clears notices across workspaces.
  - The three "skipped until phase 5" guards in the drainer are gone. The drainer's agent key
    encodes null as an empty scope, and `splitAgentKey` reads it back.
- **No import cycle.** `site-manager.ts` imports the delivery wiring, so the mail path cannot
  import it back. A leaf module, `site-manager-presence.ts`, holds its live terminal id and
  state, registered at init and cleared at shutdown. With none registered, `manager` answers
  "this Tower runs no Site Manager".
- **The resolvers.**
  - `resolveTarget` gives the live terminal with scope null.
  - `resolveAgentInRegistry` gives the Site Manager on record, so mail is held `no-live-pty`
    while it is stopped, starting or failed. It refuses when the Site Manager is off: nothing
    would deliver held mail.
  - Overloads keep `workspacePath: string` for workspace addresses, so no existing caller
    changed type.
- **The Site Manager as sender.** It is `from: 'manager'` with no workspace (whoami's order in
  the CLI's `detectSender`).
  - A bare `architect` or bare id from it is refused NO_CONTEXT with "must name the workspace".
  - It is nobody's builder.
  - Its rows store `from_workspace` NULL, not 'unknown'.
  - Its frame is `### [SITE MANAGER MESSAGE → <to> | ts] ###`, with
    `(reply: afx send manager "…")` on the footer line. The frame stays 3 lines.
- **Mail to it.** An agent in a workspace gets the cross-workspace frame: its full address,
  and a reply that works from the Site Manager's terminal. A sender with no workspace gets an
  architect header and no reply line.
- **Holds.** The held response gains an additive `recipientNote` when the recipient is the
  Site Manager and it is not ready, starting, stopped or failed. The reason stays
  `busy`/`no-live-pty`. The CLI prints the note.
- **Held-mail notice.** The Site Manager has no owner, so `escalateHeldToOwner` with scope
  null tells each sender instead, in its own workspace. The notice uses key prefix
  `mailbox-notice:manager@machine:` and includes the not-ready wording. It is cleared by that
  prefix once the mail drains. A sender with no workspace has nobody to tell, and the log
  says so.
- **Escalation SSE.** The `mailbox-escalation` event moves a workspace's held indicator, so it
  is not raised for machine scope. The row is still flagged, logged and noticed. The shared
  payload type and the VS Code extension are unchanged. Liveness and unverified notifications
  for it carry no `workspace`.
- **Between Towers.** A send from the Site Manager to another Tower is refused, reason
  `address`, before any lookup or row; `PeerSender.isSiteManager` is set only when true.
  `afx://<this-tower>/…` from it still comes back local.
- **CLI.**
  - `afx send` uses `detectSender`.
  - `--all` from the Site Manager is refused: it has no builders.
  - `afx inbox` in its terminal (the flag only) asks `GET /api/inbox?scope=machine` and skips
    the peer outbox. The route refuses `scope=machine` together with `workspace=`.
  - `afx workspace list` prints a "Site Manager (this Tower, in no workspace)" block after the
    workspaces.
  - The address book fills `siteManager {address, live, sendable, state}`;
    `AddressBookSiteManager` gains `state`.
- **Test harness.** The two-Tower harness gains per-Tower `env` and a `CliAgent.siteManager`
  flag.
- Role doc (`codev-skeleton/roles/site-manager.md`): one line saying that sending to another
  Tower is not available to it in this version.

Decisions worth knowing:
- Held mail is never held where nothing can deliver it. When the Site Manager is *off*, mail
  to it is refused with "start it with `afx manager start`". When it is stopped, starting or
  failed, mail is held `no-live-pty` with the note.
- The address book's slot is present whenever Tower runs the Site Manager's module, including
  when it is off. It then shows `live: false, sendable: false, state: off`.
- `afx inbox` reads only the identity flag, with no builder or worktree detection. A shell
  that is not the Site Manager never asks for machine scope.

Verification:
- `npm run build` passes, and `tsc --noEmit` is clean.
- The touched unit files pass (34 files, then 7 files and 474 tests after the last change).
  The new `spec-2041-mailbox-machine-scope.test.ts` has 25 tests, one per mailbox path, plus
  the structural grep check that no `workspace_path = ?` remains in the mailbox code.
- The new `spec-2041-send-manager.e2e.test.ts` passes 11/11 in 30 s, on two harness Towers
  (never 4100). It covers tests 4c, 12, 13, 14, 15 and 15a through the CLI's own `send`,
  `inbox` and `workspace list`.
  - The first run had two wrong expectations in the test, both fixed in the test.
  - The book lists `codev:architect:main`, not `codev:architect`.
  - A plain shell's rows keep the existing `from_workspace = 'unknown'`.
- The phase 3 and 4 Site Manager e2e files still pass, 20/20.
- The residue check is OK.
- porch's tests check (the full suite, 522 files) failed one test the first time:
  `peer-storage-migration.test.ts` classifies every writer of `mailbox`, and the new
  `dismissHeldWithKeyPrefix` was not in its registry. It writes local rows only
  (`remote_tower_id IS NULL`), as `dismissHeldWithKey` does, so it is registered as not
  mirrored, with the same reason. That is a real catch by a structural test, not a flake.
  porch's check then runs the suite a second time, as it must.

### Phase 5 consultation, iteration 1 (codex REQUEST_CHANGES, claude COMMENT)

- claude 1, **fixed**: with the Site Manager *off*, the immediate `afx send manager` said
  "has no live terminal". Only the registry resolver checked for off, and the route falls back
  to the live resolver's answer.
  - The live resolver now gives the same off message as the registry ("…is off… `afx manager
    start`").
  - Route tests cover off (sent now and with `--delay`: refused, no row) and stopped (held
    `no-live-pty` with the note).
  - Two stale comments are fixed.
  - The "Decisions worth knowing" line above is now true for both paths.
- codex 1, **not changed, answered** (rebuttals file): `--interrupt` bypasses the gate to and from
  the Site Manager. That is the documented operator bypass for every agent. The spec says the
  mailbox and gate work "exactly as for any agent", and the interrupt path still writes a row and
  takes the terminal's submit lock. Whether the Site Manager may interrupt a workspace's agent is
  a policy question for the owner, raised with the architect.
- Architect main's ruling on codex 1: leave `--interrupt` as it is, both ways, with no code
  check; the rebuttal stands. The owner's brief asks for no permission matrix: a role prompt and
  sensible commands. The role doc now says plainly that the Site Manager does not interrupt an
  architect or builder unless the person asked it to.

### Phase 5 consultation, iteration 2 (codex APPROVE, claude APPROVE)

- Both approved with no issues. The `off` fix holds on both send paths, and the `--interrupt`
  point is resolved by the architect's ruling.
- claude's minor notes, left as they are (it marked them "no action"):
  - In `formatMessageForTarget`, the real guard on the Site Manager branch is the adjacent
    `sender.workspace === UNKNOWN_SENDER_WORKSPACE` check; `isSiteManagerSender({ id })` reads
    obliquely.
  - `escalateHeldToSenders` arms one once-per-episode guard for the whole machine scope. A
    sender that cannot be resolved at that moment is not retried in that episode. The only such
    sender exercised is one with no workspace, which has nobody to tell.

## Phase 6 — Site status

What landed:
- `lib/harness-checks.ts`: the harness checks moved out of `doctor.ts`, async only, taking
  `{ root, env }`. codex and opencode go through `commandLaunch().spawn`, claude through
  `claudeLaunch` with `execFile`, and presence through an async `which` probe. The #1323 guard
  stays. A slow CLI does not block the event loop (tested: ticks keep firing through a 1 s sleep).
- Doctor's harness section is byte-identical. Three goldens were captured on the pre-move code
  (HEAD 9fc7fd3e0) and pass after the move: (claude signed in, codex not, opencode missing);
  (claude logged out, codex signed in, opencode installed); (claude missing, codex and opencode
  failing `--version`).
- `servers/site-status.ts`: `readSiteStatus(sources)` over injected sources; load and CPUs;
  memory with fleet RSS and RSS by workspace from the census; volumes from `fs.statfs`, deduped
  by `stat().dev`; workspaces with live agents and the origin; the Codev version; cached harness
  checks with `checkedAt`; the Site Manager's state. Every unreadable figure is null with a reason.
- `GET /api/site` behind the key (not tunnel-blocked, so the cloud proxy reaches it). The
  harness refresher starts after boot completes without being awaited, runs every 10 minutes,
  and is cleared in graceful shutdown. The route only reads the snapshot.
- `SiteStatus` and its parts in codev-types, `getSiteStatus()` in the SDK, `afx site [--json]`.

Decisions and deviations worth knowing:
- doctor keeps its own sync `commandExists`/`runCommand` for its non-harness probes (core
  dependencies). Only the harness pieces moved.
- The userinfo stripper and the `.git/config` reader live in `agent-farm/utils/git-origin.ts`,
  not in `site-status.ts`. They handle the URL and scp forms, a `<transport>::` prefix, a
  credential containing `@`, and a worktree's `.git` file (`gitdir:` then `commondir`).
- New test switch `CODEV_TOWER_HARNESS_PATH`: under a test, Tower's harness checks run only
  against stub CLIs on that PATH; with it unset they report "not checked" and run nothing. This
  keeps every test Tower from running the machine's real codex.
- Tower's claude check takes its auth mode from the home directory (root = `os.homedir()`), so
  Tower's cwd never decides it. Tested with a home config of `api-key` and a cwd config of
  `login`: the stub receives the key.
- `/health`'s fleet RSS now goes through the same `fleetMemory()` as `/api/site`; the existing
  fleet tests and the husks e2e still pass.
- Workspaces come from `getInstances()`, which hides temp-dir workspaces, so the e2e cannot show
  a temp workspace; the workspace mapping is covered by the unit test instead.
- `SiteAgent.id` is the tab id as Tower lists it, not a terminal id; the type's doc says so.
- A harness whose sign-in check times out reads `installed: true, signedIn: null` with
  "timeout: check network connection", which is doctor's own wording.

Verification:
- `npm run build` passes; `tsc --noEmit` is clean. The new and changed test files also
  type-check (three pre-existing errors in `doctor.test.ts` remain, unrelated).
- Unit: `spec-2041-site-status` 9, `spec-2041-strip-userinfo` 24, `spec-2041-harness-refresh`
  10 (fake timers), `spec-2041-harness-checks` 9, `doctor.test` 51; 100/100 across the five.
- e2e `spec-2041-site-status.e2e.test.ts` 4/4 on an isolated test Tower (never 4100): the
  contract fields; the agent-farm volume told apart by its device id; a stub codex whose `login`
  sleeps 10 s does not delay the route (it answers in well under 3 s with codex "not checked
  yet"); the harnesses once the checks finish; `afx site` in-process, JSON and plain; a keyless
  request is refused with 401.
- The Windows-gated phase 3 test now also reads `/api/site`'s volumes: the agent-farm volume's
  device equals `stat(stateDir).dev`, non-zero, with free and total space. It skips on macOS and
  type-checks here; it runs on the Windows workflow.
- The residue check is OK.
- porch's tests check (the full suite, 526 files) failed one test the first time:
  `windows-console-spawn-guard.test.ts` (#1919). `lib/claude-cli.ts` is now reachable from Tower
  (site-status → harness-checks → claude-cli), and its three `execFile`/`execFileSync` calls had
  no `windowsHide`, so Tower's claude check would have opened a console window on Windows. They
  now pass `windowsHide: true` (a no-op on POSIX). This was a real catch by a structural test,
  not a flake. porch's check then runs the suite a second time, as it must.

### Phase 6 consultation, iteration 1 (codex APPROVE, claude APPROVE)

- codex approved with no issues.
- claude approved with five minor notes, none blocking. Checked against the code:
  1. `memory.byWorkspace` keys versus `workspaces[].path`: **no change needed**. `getInstances()`
     builds its paths from `known_workspaces` and from `terminal_sessions.workspace_path`, the very
     column `byWorkspace` reads, so the two always join.
  2. and 3. Deleted workspace directories giving `device: null` rows and "not a git repository":
     **no change needed**. `getInstances()` already drops a workspace whose directory does not
     exist, so these arise only if a directory vanishes between that check and the read.
  4. `formatBytes` lives in `lib/migration-backup-audit.ts`: left; moving it is churn.
  5. On Windows, `runCli`'s SIGTERM to a `.cmd`-wrapped child may leave the real CLI running past
     the timeout. The answer (`timeout`) is right; the same shape as the sync path it replaced.
     Left as it is.

## Phase 7 — Workspace setup (2026-12-02)

`afx workspace setup <repo> [<dir>]` (`agent-farm/commands/workspace-setup.ts`, wired in
`cli.ts` with `-p/--port` like `afx site`).

- The source allowlist (`checkSource`, pure): https://, ssh://, the scp form
  `[user@]host:path` (the host starts with a letter or digit) and an absolute local path. Refused
  before anything runs: empty, a control character, a leading `-`, any remote-helper form
  (`^[A-Za-z0-9+.-]*::`, which is git's own rule plus the empty transport), any other scheme
  (`git://`, `file://`, `http://`, and `HTTPS://` too: the scheme must be exactly `https` or
  `ssh`), an ssh/https URL whose user or host starts with `-` after percent-decoding, and on
  Windows a drive-relative `C:repo`. No refusal repeats the source (it can carry a token); a
  refusal names only the scheme or transport.
- The destination (`resolveDestination`): `<dir>` (relative to the cwd, `~` expanded), else
  `siteManager.workspacesDir/<name>` from `loadMachineConfig()`. The name is the last path
  component minus `.git`; it must be a single safe component (also no `:` and no control
  character, a little stricter than the spec's wording) and resolve to a direct child of
  `workspacesDir`. A relative `workspacesDir` is refused. The destination must not exist (lstat,
  so a dangling link counts), and its parent must already be a directory: setup creates no
  leading directories, so nothing it could leave behind is outside the destination.
- The clone: setup claims the destination with a plain `mkdirSync` (fails if anything appeared
  since the check), then `spawn('git', ['-c', 'protocol.ext.allow=never', 'clone', '--', src,
  dest], { shell: false, windowsHide: true, stdio: ['ignore', 'inherit', 'inherit'] })` with
  `GIT_ALLOW_PROTOCOL=https:ssh:file`. stdin is ignored: git's own prompts read /dev/tty.
- Failures: a failed clone removes the destination (it was created by this run) and launches
  nothing; a clone whose launch fails is kept and the error names the path, the launch error and
  the retry (`cd <path> && afx workspace start`; `afx workspace start` takes no path argument,
  so the spec's `afx workspace start <path>` is spelled that way).

Deviation from the plan:
- **Launch goes through `POST /api/workspaces/:enc/activate` (the SDK's `activateWorkspace`), not
  `POST /api/launch`.** Both routes call the same `launchInstance` (adopt, register, start the
  architect). `activate` is what `afx workspace start` uses, so setup and its retry take one path
  and no new SDK method is needed. The client is built with a 60 s request timeout, not the
  default 10 s, because Tower's adoption (`npx codev adopt --yes`) may take up to 30 s.

Tests:
- `spec-2041-workspace-setup.test.ts`, 47 tests: the allowlist (accepted forms, 19 refused forms,
  Windows paths, no token in a refusal); the name rules; and `workspaceSetup` with a passthrough
  `vi.fn` spy on `node:child_process`'s `spawn` and a local bare repository. Every refused source
  leaves `spawn` uncalled, also through `runAgentFarm` (exit 1). Clone into `<dir>`, a relative
  `<dir>`, and `workspacesDir` read from a temp HOME's `~/.codev/config.json`. Refusals: no dir
  and no `workspacesDir`, a relative `workspacesDir`, an existing empty and an existing non-empty
  destination (left untouched), unsafe derived names (`..`, `.git`, an empty path, `b:c`), a
  missing parent. A failing clone leaves no directory and launches nothing. A failing launch
  keeps the clone and names path and error, also through the CLI against a closed port (exit 1).
- `spec-2041-workspace-setup.e2e.test.ts`, 2/2 on an isolated test Tower (Site Manager off):
  setup from a bare repository, then the workspace is in `/api/workspaces` (active) and in the
  address book (running, with its architect); a second setup into it is refused. The clone goes
  under `~/.agent-farm/test-workspaces/` as other e2e tests' workspaces do, since
  `/api/workspaces` hides temp-dir workspaces. The repository carries `codev/`: adoption runs
  `npx codev adopt`, which on a machine without Codev fetches from the network, so the e2e does
  not adopt; the "adopted" report is unit-tested and adoption itself is `launchInstance`'s
  existing, tested behaviour.
- Build green; both new test files type-check; the residue check is OK (the refused-source
  payloads no longer mention `/tmp`).

### Phase 7 consultation, iteration 1 (codex COMMENT, claude APPROVE)

- porch's checks passed on the first `porch done` (build 17 s, full suite 259 s): one full-suite
  run this phase.
- codex: COMMENT, no blocking issue. Its one note is the launch-route deviation above, already
  recorded.
- claude: APPROVE, with four non-blocking suggestions. Checked against the code:
  1. git's prompts can block the clone: **changed**. git's credential prompt opens /dev/tty
     directly, so in the Site Manager's terminal a private repository with no stored credential
     would hang the clone. The clone's environment (`gitCloneEnv`) now sets
     `GIT_TERMINAL_PROMPT=0`, so it fails with git's reason; credential helpers still answer. The
     unit test asserts it. ssh's own prompts are left: forcing `GIT_SSH_COMMAND='ssh -o
     BatchMode=yes'` would override a user's `core.sshCommand`. No clone timeout: a large
     repository legitimately takes long.
  2. A raw `EEXIST` from the claiming `mkdirSync`: **changed**. It now reads as a refusal like the
     others, and says the path was left as it is.
  3. `~` in the source is not expanded: **no change**. The spec's allowlist is an absolute local
     path, and the refusal already says "an absolute local path".
  4. git's inherited stderr can echo a credential-bearing URL to the invoking terminal: **no
     change**. That is the caller's own terminal, as when running git by hand; nothing Tower
     returns carries it.
- After the two changes: build green, unit 47/47, e2e 2/2.

## Phase 8: Workspace removal (`afx workspace remove`, the purge route, command docs)

What landed:
- `commands/workspace-remove.ts`: `afx workspace remove <workspace> [--yes] [--force] [-p]`. Dry
  run by default. The command does the filesystem and git checks and the deletion; Tower answers
  what only it knows (is the workspace known, what still runs, the other workspaces) and purges.
  - Refused always: unknown to Tower (a builder worktree gets its own wording, pointing at
    `afx cleanup`); running; a symlinked target; a filesystem root, home, the Site Manager's
    home, the agent-farm directory, or anything inside or holding one (checked before Tower is
    asked, and nothing under such a target is walked); inside or holding another known
    workspace; a mount point (an entry on another `dev`) and, on Windows, a link or junction,
    found by a `lstat`-only walk that never enters another device; an unreadable entry.
  - Refused unless `--force`, from local refs only: uncommitted/untracked files (`git status
    --porcelain -z --untracked-files=all`), stashes, each local branch's commits not reachable
    from `--remotes` (no remote counts every commit, with a note), detached HEADs, in every
    worktree of the repository and every initialized submodule (gitlinks from `ls-files --stage
    -z`, recursive); not the top of its own repository, or any git failure, counts as unsaved.
    git runs with no shell, `-c core.fsmonitor=false`, `GIT_OPTIONAL_LOCKS=0`,
    `GIT_TERMINAL_PROMPT=0`.
  - The report gives files, directories, links and bytes, the builder worktrees, and a summary of
    git-ignored entries per tree (not counted as work).
  - `--yes` runs every check again in the same run, deletes, then calls the purge. A failed
    deletion exits non-zero, names the entry and what remains, and never calls the purge.
- `servers/workspace-removal.ts` and `POST /api/workspaces/remove-records` (exact route in
  `tower-routes.ts`). It refuses `NOT_KNOWN` (404), `DIRECTORY_EXISTS` (409, `lstat`: anything
  but ENOENT counts as present) and `RUNNING` (409), then purges in one transaction:
  `known_workspaces`, `architect`, `builders`, `terminal_sessions`, `file_tabs`, `cron_tasks`,
  peer grants (`removeGrantsForWorkspace`, new in `peer/store.ts`, the only writer), and held mail
  dismissed (`dismissHeldForWorkspace`, new in `db/mailbox.ts`, mirroring accepted-once rows like
  `dismissHeldForAgent`). "Running" is: a live terminal in `workspaceTerminals` whose entry is in
  the tree, a `terminal_sessions` row in the tree, or a shellper of this Tower (census +
  `isTowerShellper`) whose config `cwd` is in the tree; an unreadable process table counts as
  running.
- Docs: the afx skill (all four copies byte-identical) gains `afx send manager`, the whoami
  site-manager type, `afx site`, `afx manager`, `afx workspace setup|remove`, and `manager` in the
  reserved names; `agent-farm.md` and `overview.md` in both trees gain the same commands. Skill
  hashes regenerated (2 lines; root-doc hashes unchanged).

Deviations from the plan, all small:
- The purge lives in a new `servers/workspace-removal.ts`, not in `tower-instances.ts`: one
  module with injected deps, so the route is unit-tested on an in-memory database without Tower's
  mocks. `tower-instances.ts` is unchanged.
- The route also answers `{ dryRun: true }` with the check only. The command's "running" refusal
  and the purge's then come from one computation; a second route was the alternative.
- The contract (route name, types, `isWithin`) is in `lib/workspace-removal-contract.ts`, so the
  command does not load Tower's server modules. For the same reason `siteManagerHome` moved to
  `utils/site-manager-identity.ts`; `servers/site-manager.ts` re-exports it.
- Deletion reuses `removeWorktreeDirectory` (link-safe, retries, Windows read-only files) with a
  new `stayOnDevice` option (fails `EXDEV` at a directory on another device), not a second walker.
- Windows reparse points: no separate attribute read. libuv's `lstat` reports symlinks and
  junctions as links (refused on Windows), and a mounted volume, which it stats through, as on
  its own device (refused as a mount point). Other reparse kinds (cloud placeholders, dedup) are
  not boundaries. Inferred from libuv's source, not run on Windows; the unit tests simulate both.
- Beyond the spec, worktrees of the repository that lie outside the workspace are checked too
  (deleting the workspace deletes their git data), with a note in the report.

Tests:
- `spec-2041-workspace-remove.test.ts` 25/25: temp trees and real repositories for every refusal
  and unsaved case in test 18 (dirty, untracked, stash, no remote, branch ahead, detached HEAD,
  builder worktree, submodule, not git, `--force`); a mount point through an injected `lstat`;
  a Windows junction through `platform: 'win32'` and a real symlink, which on POSIX is removed as
  a link with its target intact; `--yes` re-checks after an earlier clean dry run; fault
  injection (an `EACCES` unlink) leaves the purge uncalled and lists what remains; `stayOnDevice`
  never enters the other device; through the CLI, a root is refused before Tower is asked, and a
  closed port fails loudly.
- `spec-2041-purge-route.test.ts` 8/8: refusals for an existing directory, a live terminal in a
  builder worktree, a leftover session row, an in-tree shellper (a sibling-prefixed path is not
  in the tree), an unreadable process table, unknown/relative paths; a dry run changes nothing; the
  purge clears every kind, keeps the `all` grant and the other workspace's records, dismisses held
  mail and keeps delivered history.
- `spec-2041-workspace-remove.e2e.test.ts` 3/3 on an isolated test Tower: setup → refused while
  running (a live architect terminal named) → stop → dry run clean and the purge route refuses
  while the directory exists → `--yes`: directory gone, out of `/api/workspaces`, zero rows in
  every record table, held mail dismissed. The fixture carries codev's own `.gitignore`, so a
  launched workspace reads as clean.
- Targeted: worktree-links, tower-routes, skill/doc sweeps, site-manager config: 440/440.

### Phase 8 checks, first run: 30 failures in 6 files, two causes, both mine

- **`siteManagerHome` in the identity module broke agent-farm isolation.** vitest's setup file
  imports `utils/site-manager-identity.ts` (for `SITE_MANAGER_ENV`) before it pins
  `CODEV_AGENT_FARM_DIR`; my move put an `AGENT_FARM_DIR` import there, so `codev-core/constants`
  loaded first and froze on the real `~/.agent-farm`. 28 tests (cloud-config, tower-cloud-cli,
  #1597's isolation test, harness-integration) read or wrote the real directory's path. Fixed:
  `siteManagerHome` has its own module, `utils/site-manager-home.ts`; the identity module is
  back as it was.
- **The mailbox structure tests.** `dismissHeldForWorkspace` matched by `workspace_path = ?`
  instead of the store's `SCOPE_MATCH` (`IS ?`), and was not in the mirrored-writer registry. It
  now uses `SCOPE_MATCH`, is registered as mirrored, and has its own `mirror:` test and an
  atomicity case.
- After the fix: the six files plus the new and Site Manager tests 249/249, type-check clean,
  e2e 3/3. This makes porch's full suite run twice this phase.

### Incident, 2026-12-02 12:12–12:17 UTC: the phase 8 suite wrote to the live Tower's `~/.agent-farm`

What happened. From 12:00:14 to 12:18:24 UTC `utils/site-manager-identity.ts` imported
`@cluesmith/codev-core/constants` (my move of `siteManagerHome`). `vitest-setup.ts` imports that
module, so codev-core fixed `AGENT_FARM_DIR` on the real `~/.agent-farm` before the harness set
`CODEV_AGENT_FARM_DIR`. In porch's full suite (12:12:44–12:17:21) in-process code then used the
real directory:
- `cloud-config.json` was written with a test registration and deleted (cloud-config,
  bugfix-1871-cloud-identity, tower-cloud-cli tests). The live Tower saw the config change and
  then disappear, and is no longer registered with Codev Cloud. The staging key is gone.
- `machine-id` was rewritten.
- `test.db` and its two side files were written. Left in place for main.

Only 6 of the 30 failing tests' files reported it. The rest wrote silently and passed.
- `global.db`: no route reaches it. `getGlobalDbPath()` gives `test.db` under `NODE_ENV=test`. main
  checked the live database read-only: installed schema, integrity ok, no test rows.
- `local-key` was read, not written. The #1597 canary's assertion diff printed 37 of its 64
  characters into porch's check log. That log is now redacted and git-ignored; a search of the
  worktree, scratchpad and history finds the prefix nowhere else. main is not rotating the key
  (localhost only).

Response, on main's instructions:
- Stopped the second suite.
- Answered cause and exposure.
- Redacted the log.
- Stopped two leftover test shellpers of mine (pids 59131 and 59133, verified by main).
- Touched nothing in `~/.agent-farm`.

Fixed in c7bca2231: `siteManagerHome` lives in `utils/site-manager-home.ts`.

**The guard (this PR).** `vitest-setup.ts` now stops every test whenever the directory a test would
use is the developer's real one. The real directory is taken once per process, before any test can
change HOME. The helper is `src/__tests__/helpers/agent-farm-guard.ts` and imports Node built-ins
only.
- At setup, it throws before any test file loads:
  - when `CODEV_AGENT_FARM_DIR` itself is the real directory;
  - when the setup file's own static imports reach codev-core. Then the constant is already
    evaluated, so it is read and compared, and the message names the chain. Reproduced by putting
    the import back into the identity module, under a temporary home: "Import chain:
    vitest-setup.ts -> src/agent-farm/utils/site-manager-identity.ts ->
    @cluesmith/codev-core/constants", no tests collected.
- A `beforeAll` and a `beforeEach` read codev-core's constant as the test file holds it. They run
  before the file's own hooks and every test body.
- Why not one top-level read: evaluating the constant at the top of the setup fixes it before a
  test file's `vi.hoisted` points the variable at its own directory. Tried it: 22 cloud-config
  tests failed.
- Tests, `src/__tests__/agent-farm-guard.test.ts` (11):
  - the import parser and the chain finder;
  - the real `vitest-setup.ts` has no chain to codev-core;
  - the error, for a trailing separator and through a symlink;
  - three child vitest runs of the real harness around a probe test that writes a marker into the
    directory it resolves, all under a temporary home:
    - control: it runs, in the sandbox;
    - the incident (a setup file evaluating codev-core before the harness): the test is skipped,
      the file fails with the guard's message, and no marker;
    - `CODEV_AGENT_FARM_DIR` at the real directory: setup fails, no marker.

**For the review: why the import order beat the environment variable.**
- ES module static imports are hoisted. Every module a file imports, and everything those import,
  is evaluated before the first line of the file's own body.
- `AGENT_FARM_DIR` is a module-level `const` that reads `process.env.CODEV_AGENT_FARM_DIR` once,
  when `constants.ts` is evaluated.
- The pin is an assignment in `vitest-setup.ts`'s body. Once a module that setup imports
  (transitively) imported codev-core, the constant was computed from an unset variable, which
  meant `homedir()/.agent-farm`. The later assignment changed the variable and nothing that had
  already read it.
- Child processes and test Towers read the variable afresh, so they stayed sandboxed. That is why
  it looked fine from outside.
- The pin had been safe only because nothing the setup file imported happened to reach codev-core.
  No test enforced that until now; the comment above the pin said so, but nothing held it.

**Proposal for the review (not done here): codev-core reads the directory at call time.**
- Replace the exported constant with `agentFarmDir()`, which reads `CODEV_AGENT_FARM_DIR` (else
  `homedir()/.agent-farm`) on every call. Its derived paths (`LOCAL_KEY_PATH` in `auth.ts`,
  `getCloudConfigPath`, `getMachineIdPath`, `getGlobalDbPath`, the IDE record, hooks, logs) would
  then follow whatever the environment says at the moment of use.
- That removes the import-order hazard entirely. The harness's pin then works wherever it sits,
  and a test can point the directory at its own place without `vi.hoisted`.
- Costs:
  - about 15 call sites across codev and core;
  - `vi.mock` factories that replace `AGENT_FARM_DIR` (ide-record, ide-extensions, ide-server-*,
    ide-forward-integration) would move to setting the variable;
  - production behaviour changes only if something sets the variable mid-process, which nothing
    does.
- Tower still keeps one value for its lifetime by reading it once at start, as its ownership claim
  already does.
- The guard stays either way: it is what catches the next route nobody thought of.

### Phase 8 consultation, iteration 1 (codex REQUEST_CHANGES, claude APPROVE)

- porch's checks: the third full-suite run this phase passed (build 14 s, suite 232 s). The first
  was the incident above; I stopped the second.
- codex, REQUEST_CHANGES: a failing `git ls-files --others --ignored` was skipped silently, but the
  spec counts any git failure as unsaved. **Changed.** It is now unsaved ("its ignored files cannot
  be listed"). The test is table-driven over all nine git commands the inspection runs (rev-parse,
  remote, for-each-ref, rev-list, stash, worktree list, status, ls-files --ignored, ls-files
  --stage). Each case fails one command on an otherwise clean workspace that has a detached
  worktree outside it, and checks it is unsaved and refused without `--force`. 34/34.
- claude, APPROVE, with notes:
  1. On Windows every link or junction in the tree is a refusal no flag overrides. Codev's runnable
     worktrees (`createWorktreeLink`) and pnpm's `node_modules` make junctions there, so removal
     would refuse such workspaces outright. **No change: this is the approved spec** (open point 5
     and test 18 say "a junction or other reparse point", refused always). It goes to the
     architect as a spec question. The alternative: treat Windows links as POSIX ones (removed as
     links, never followed, which `removeWorktreeDirectory` already does), and keep refusing volume
     mount points, which libuv stats through and so read as another device.
  2. A target that is the Site Manager's home gets two refusal lines (its home, and inside the
     agent-farm directory). No change: both are true, and each refuses on its own.
  3. An entry that cannot be read is a refusal, so the check is sensitive to a file vanishing
     mid-walk. No change: the workspace must be stopped first, and a refusal is the safe side.
  4. The report goes to `console.log` while status lines go through `logger`. No change: the report
     is the command's output on stdout, as with `afx site`.
  5. PR, Windows workflow and the by-hand pass are still open, as expected at this point.

### Architect's ruling, 2 Dec 2026: Windows links are removed as links

main ruled for option (b): on Windows, symlinks and junctions are removed as links, as on POSIX. Its
five conditions, and what was built for each:

1. **Windows-gated test.** `spec-2041-workspace-remove.windows.test.ts`.
   - Set-up: a junction and a directory symlink lead out of the workspace to a folder holding a
     marker file, beside a junction inside it.
   - Dry run: lists all three with their targets and refuses nothing.
   - `--yes`: removes the workspace, and the folder and its marker are untouched.
   - It also checks the assumption below on the real platform: for each of the three links, the
     listing and `lstat` both say "link".
   - It throws, rather than skips, if the runner cannot create a directory symlink.
   - It must run, not be skipped, in the Windows workflow's unit job on this PR; I'll confirm
     that from the run's JSON report. With its skip lifted locally, its logic passes on macOS.
2. **No guessing.** The walk compares each entry's kind in the directory listing (`readdir`
   with types) with its `lstat`.
   - On Windows, libuv's listing marks every reparse point as a link, from its attributes.
     `lstat` reports only symlinks and drive-letter junctions as links, and stats any other
     reparse point (a volume mount point, a cloud placeholder, any other type) straight through.
   - So a disagreement means a reparse point of another kind, and it is refused. So are a link
     whose target cannot be read and an entry whose `lstat` fails.
   - If the listing assumption were wrong, junctions would be refused, and the Windows test
     fails: a wrong assumption fails safe.
   - Deletion checks the same thing as it goes. A new `checkKinds` option on
     `removeWorktreeDirectory` fails with `EKIND` at any entry whose listing and `lstat`
     disagree, so the instant between `--yes`'s check and deletion cannot slip one through.
   - Unit tests cover both directions of disagreement, an unreadable target, and the deletion
     guard.
3. **Volume mount points** stay refused. libuv stats through them, so they read as a directory on
   another device. The listing check refuses them too.
4. **The dry run lists links with their targets.**
   - Every link leading out of the tree is listed.
   - Links inside it are listed up to twenty, then counted: a pnpm install has thousands.
   - "Out" is judged on native real paths, so the runner's 8.3 temp names compare with a
     junction's long target.
5. **Spec amended** in the same commit: open point 5's two bullets and test 18, marked as the
   ruling. The plan's phase 8 line ("checking reparse attributes on Windows") is left as written;
   the listing comparison is how attributes reach Node.

Docs: the afx skill (all four copies), `agent-farm.md` in both trees; skill hashes regenerated.
Tests: removal unit 38/38, worktree-links 18/18, doc sweeps 104/104, e2e 3/3.

### Phase 8 consultation, iteration 2 (codex APPROVE, claude APPROVE)

- porch's checks passed (build 18 s, suite 280 s).
- codex: APPROVE, no issues. It confirms the git-failure fix.
- claude: APPROVE, with four notes:
  1. "`TreeFs.realpath` is `fsp.realpath`, not native." **A false positive.**
     `fs.promises.realpath` calls `binding.realpath` (libuv's native realpath); only the callback
     `fs.realpath` is the JS implementation. A comment now says so.
  2. A workspace that is itself a linked worktree gets the note "removing the workspace deletes
     its git data" about its main checkout, which is the wrong way round. **Changed.** git lists
     the main checkout first, and for that entry the note now says the checkout is not deleted
     (git keeps a stale worktree record that `git worktree prune` clears) but is checked too.
     The behaviour stays conservative. New test. 39/39.
  3. Mount points are looked for among directories only. **Comment added:** a file bind mount
     counts as a file, and unlinking it fails busy, which deletion reports as a part-way failure
     with the records kept.
  4. `peer_outbox` rows from the removed workspace are not purged. They are outside the spec's
     list, so this went to the architect as a question, not a change.

### Merge of main (86 commits), before PR 1

Conflicts were in `mailbox-delivery.ts`, `mailbox-wiring.ts` and `tower-routes.ts`.
- **#2036** scoped held-mail broadcasts to their workspace, and this branch adds machine-scope
  mail (`workspace_path` null).
  - The `onHeldStateChange` port now takes a `MailScope`.
  - A machine-scope change broadcasts unscoped, like one that spans workspaces.
- **`doctor.ts`**: main's new codex sandbox check calls `errorMessage()`, which this branch had
  moved to `lib/harness-checks.ts`; it is exported from there now.

Post-merge full suite: one failure, and it was this branch's own sweep test doing its job. Main's
new `bugfix-2036-shared-overview-build.e2e.test.ts` starts a Tower without
`CODEV_TOWER_SITE_MANAGER: 'off'`, so here it would launch a real harness. The switch is added
and the e2e passes.

Also green after the merge:
- the sdk suite, 541;
- vscode unit, 2103;
- the types contracts, and type-checks for the sdk and the vscode extension.

### Unsent mail on removal (architect's ruling, 2 Dec 2026), and PR #2042's first CI

The ruling: fix it here IF local. **It went the local way: no new state, no schema change, no
peer-contract change.**
- **Messages waiting for another Tower.** `peer_outbox` already has the end state `dismissed`.
  `Outbox.dismiss()` is a human's cancellation, the path `afx inbox dismiss` takes: the peer's
  queue sees it and the sender is not told. The purge finds the workspace's held messages with
  `heldOutboxForWorkspace()`, the overview's canonical match, and dismisses each through the
  outbox before the record transaction. One whose relay call is in flight is left to its
  answer, as `afx inbox dismiss` leaves it, and is named in the result with the command that
  ends it.
- **Delayed sends not yet due.** `mailbox` rows from the workspace with `not_before > now`,
  matched canonically and dismissed with the existing `dismiss()` (mirror included), inside the
  record transaction.
  - Due held mail it sent to other workspaces is left alone. It was sent; it waits in the
    recipient's mailbox, and delivering it once is the recipient's business, not a retry.
- **The dry run:** the check carries `unsent: { peerMessages, delayedSends }`, and the report
  says "Mail its agents sent that has not left yet is cancelled (…)". The result prints what was
  cancelled.
  - Both fields are optional on the afx/Tower contract (not the peer contract): an older Tower
    sends neither and cancels nothing.
- **What else retries by itself, keyed to the workspace:**
  - cron reads its tasks from the registered workspaces' directories on every tick, so it stops
    with the registry entry;
  - held mail to its agents and cron notices are already dismissed;
  - nothing else found.
- Tower now broadcasts `overview-changed` after a purge, so other windows drop the workspace
  and any cancelled mail at once.
- Tests:
  - purge route: 14 (real `peer_outbox` rows, an in-flight one, delayed sends due and not due,
    another workspace's);
  - command: 42;
  - removal e2e: 3.
- Spec open point 5 and the docs (afx skill ×4, `agent-farm.md` ×2) amended; hashes regenerated.

PR #2042's first CI run had three failures. Two were mine, one is flaky:
- **`cross-workspace-addressing.e2e`** expected the old `afx workspace list`. Phase 2 added the
  Site Manager block, and porch's checks do not run the e2e suites, so it was never caught.
  Expectations updated; 19/19.
- **`spec-2041-site-manager-session.e2e` test 5** timed out, locally too. Not a product bug:
  - `startTower` puts the Tower's stderr into flowing mode at spawn; `TestTower` attached its
    listeners only once the port answered.
  - Tower writes ERROR lines to stderr, and after the merge a Site Manager that cannot start
    fails within 72 ms of boot, before the attach. Its line went only to `startTower`'s capture.
  - `startTower` gained `onOutput`, attached at spawn, and `TestTower` uses it. 8/8.
- **Flaky, not this branch:** `bugfix-1853-check-output.test.ts` ("prints the end of the
  output…"). It assumes the check's stdout summary arrives after its stderr FAIL block, but two
  pipes are not ordered. On CI the summary came first and fell outside the printed tail. It
  passes 5/5 locally, and the branch does not touch porch. Left running; named under Flaky Tests.

## Phase 8, end: Windows unit failures, and afx follows its own Tower (2 Dec)

**The Windows links test ran and passed** on windows-latest (run 46889064991, head 3f0c1140c,
status `passed` in the unit job's JSON report, not skipped). That met the architect's first
condition on the links ruling.

**The same run had 49 failures in this branch's tests**, all of them in tests never run on
Windows:
- `GIT_CONFIG_GLOBAL=os.devNull` in the fixtures: on Windows that is `\\.\nul`, which git cannot
  read. 32 removal tests failed, and the setup suite's `beforeAll`. Fixed with an empty gitconfig
  file, as `git-fixture.ts` already does. Temp roots now use `realpathSync.native`.
- An open `global.db` handle at cleanup (EBUSY) in `spec-2041-whoami`: 13 tests.
- `USERPROFILE` not set beside `HOME` in the controls test. On Windows `os.homedir()` reads
  `USERPROFILE`, so the machine config was not found.
- The machine-scope readers test canonicalized a path before the directory existed. On Windows
  an 8.3 temp name expands only for an existing path.
- A clone's README compared byte for byte. The runner's git checks text out with CRLF.
- `spec-1134-whoami` and `peer-pipeline` (one test each) timed out. Both files ran about twice
  as slow as on the baseline Windows run, and every other test in them passed. I'm watching
  whether they recur on the full re-run.
- Targeted re-run (`filter=spec-2041`, run 46892818429): 330 passed, the CRLF test the only
  failure. Fixed after that run.

**afx and `CODEV_TOWER_PORT`.** Before the by-hand pass I found that no afx command read
`CODEV_TOWER_PORT`. Each used `--port`, else 4100, and `afx workspace stop` had no `--port`. So a
Site Manager on a test Tower would have sent `afx site`, `workspace setup` and `workspace stop`
to the live Tower on 4100. That is the same class of accident as this morning's. The architect
chose option (1): fix it in this PR, as its own commit. The rules:
- The order is `--port`, then `CODEV_TOWER_PORT`, then 4100. It is read when a command runs,
  through one resolver (`agent-farm/lib/tower-port.ts`), never at import.
- A set variable that is not a port is an error naming it. The empty string counts as set:
  `env -u` unsets it.
- When no Tower answers on the port the variable names, the command fails. A note on stderr,
  written once per process, gives the port and why it was chosen. afx never tries 4100 instead.
- `afx workspace stop` gained `--port`.

What changed:
- `lib/tower-client.ts`: the CLI's `TowerClient` resolves the port when it is constructed and
  keeps it as `towerPort` (port and source). `getTowerClient()` reuses its client only for the
  same port and source. Every `new TowerClient()`/`getTowerClient()` caller goes through this:
  send, spawn, status, attach, cleanup, interrupt, open, reset, self-refresh, shell, workspace
  *, manager, site, peer, tower-cloud, porch's notifications and overview refresh.
- `cli.ts`: every Tower `--port` is checked by the resolver. `'12abc'` used to parse as 12; it is
  now an error. The help text names the order.
- `cron.ts` and `inbox.ts`: `options.port || 4100` became `options.port`.
- `tower.ts`: start, stop and status resolve the port. `start.ts`, when it starts a Tower itself,
  starts the one its client asked for.
- `rename.ts` read `TOWER_PORT`, which nothing sets, so it always reached 4100. It now resolves.
- `ide.ts`: its raw `/api/ide` request resolves the port, and the "not running" error names it.
- `spawn-worktree.ts`: the role's `{PORT}` uses the resolved port. No shipped role contains
  `{PORT}` today.
- `tower-cron.ts`: task commands ran with Tower's own environment, without `CODEV_TOWER_PORT`. An
  `afx` in a test Tower's cron task would have reached 4100. They now get `withTowerPort`, like
  every other session.
- `lifecycle-reporter.ts` (the hook script): it parsed leniently and fell back to 4100 on a bad
  value. A value that is not a port now reports nothing: a hook must never fail its harness, and
  must never report to another Tower.

What was left, and why:
- The VS Code extension keeps its own `towerPort` setting (4100), per the architect's
  instruction. It is not launched by Tower and has no `CODEV_TOWER_PORT`.
- The sdk `TowerClient` keeps `options.port ?? 4100`. The sdk is environment-agnostic (no
  `process.env`); the CLI's wrapper always passes a resolved port. The sdk node adapter builds
  no Tower URL.
- `tower-server.ts` listens on the port it is given (`afx tower start` passes the resolved one).
- `withTowerPort` in `agent-env.ts` writes the variable; it does not read it.
- `codev doctor`'s Tower Environment check: I first left it on 4100. The architect ruled
  otherwise, and it now follows the resolver. A doctor that ignores the variable that decides
  which Tower you talk to hides the fault it exists to show. A set-but-invalid value is a
  warning naming the variable, and the Tower checks are skipped: no abort, and no quiet 4100.
  The heading names the port and, when it came from the variable, says so. Covered by
  `doctorTowerPort` and two whole-doctor runs in `doctor.test.ts`.
- consult and codev-core never talk to Tower.

Tests:
- `spec-2041-tower-port.test.ts`: the resolver's three cases; invalid values (8 forms); an
  invalid `--port`; the client reading the variable at call time; refusal on a bad variable;
  only the variable's port asked, with one note.
- `tower-cron.test.ts`: a task command gets the Tower's port over an inherited one.
- `lifecycle-reporter.test.ts`: `<port>x` reports nothing.
- `spec-2041-tower-port.e2e.test.ts`, on an isolated test Tower:
  - the Site Manager's own terminal runs the built `afx manager status --json` with no
    `--port`, under a port recorder (`helpers/port-recorder.mjs`, loaded with `--import`);
  - it answers with that Tower's Site Manager terminal id, and the only port it connected to
    was the test Tower's. 4100 was never contacted.
  - Outside any Tower: a dead port named by the variable fails with the note and contacts
    nothing else; a variable that is not a port fails before any connection. 3/3.
- Docs: the afx skill (×4) has a "Which Tower" paragraph; `agent-farm.md` (×2) states the order
  everywhere a default was stated; skill hashes regenerated.

## Phase 8, end: the by-hand claude pass (2 Dec)

On an isolated Tower (a random port, its own agent-farm directory and socket directory, an
inert architect), with a real claude as the Site Manager:

- **Load and disk.** It ran `afx site` and answered: the load, the free space on the
  agent-farm volume, and memory. It added `memory_pressure` on its own to explain that "free"
  memory on macOS counts the cache as used. Right, and it said the harness lines were "not
  known" because the Tower ran under a test.
- **Setup.** `afx workspace setup <bare repo> <dir>` cloned the repository, adopted it and
  started it. `demo:architect:main` was live. It noted that the adoption files were left
  uncommitted, for the person.
- **Stop, then the removal report.** It stopped the workspace with
  `cd <dir> && afx workspace stop`. Claude Code's auto-mode classifier denied the report-only
  `afx workspace remove`, even with `Bash(afx:*)` allowed. The Site Manager did not work round
  the denial: it inspected read-only and told the person. When asked outright, it ran the
  report.
- **Removal, on the person's word.** It ran the report again first, then `--yes --force`
  (force for the 32 untracked adoption files, on the person's word). The tree was gone, and
  Tower's records with it (registry 1, architect 1). I checked through the API and the
  database: no rows anywhere, and the source repository untouched. The Site Manager kept
  `notes.md` throughout.
- **Restart.** The by-hand Tower was restarted on a new build mid-pass. The Site Manager
  reconnected to the same terminal (same shellper) and kept its context.

Found, and fixed in this PR (b9a962475):

- **A path someone only asked about counted as a workspace for removal.** Reading a path's
  terminals (`/api/overview?workspace=`, which `afx status` sends for the directory it runs in)
  leaves an empty slot on Tower's terminal map, and removal's known-workspace list included
  every slot. So `afx status`, run in the Site Manager's directory, made
  `/Users/mwk/Development/cluesmith` a "workspace". That had two effects:
  - `demo` under it was refused as "lies inside another workspace".
  - Worse, a directory that never was a workspace became a removal target, against "refused
    always: a target that is not a workspace Tower knows".

  Removal now counts what Tower recorded (`known_workspaces`, terminal-session rows) or holds
  a terminal for (`getRecordedWorkspacePaths`). The tests:
  - a unit test (`spec-2041-machine-scope-readers.test.ts`);
  - a step in `spec-2041-workspace-remove.e2e.test.ts` that reads the overview for the
    parent, as `afx status` there would. It is red on the old build (the parent was accepted
    as a target and `doomed` refused) and green on the new one (3/3).

  Re-run by hand after the fix: with the phantom recreated, `demo`'s check had no other
  workspaces.

Found, and put to the architect:

- `afx workspace remove demo` reads `demo` as a path from the working directory, not as the
  name `afx workspace list` prints. The Site Manager recovered by passing the full path.
- `/api/workspaces` (the dashboard's list, and `afx status`) still lists a path only asked
  about, as "inactive". That is the listing reader (`getKnownWorkspacePaths` through
  `getInstances`); it predates this PR and I left it. It matters for phase 9's page, which
  lists workspaces.

My fixture error, for the record: the first attempt put the fixtures inside this builder
worktree. Tower rightly refused to activate a workspace under a builder worktree, and `afx`
in the Site Manager's terminal took itself for a builder. I moved the fixtures to a directory
outside any repository and started again.

## Phase 8, end: the architect's two rulings on the by-hand findings (2 Dec)

**(2) The root: a read creates no slot.**

`getTerminalsForWorkspace` stores its rebuilt entry only when the path already had a slot, or
the rebuild found terminals. `getRehydratedTerminalsEntry`, behind `/api/overview` and
`/api/state`, returns the stored entry, or else one it does not keep (file tabs, no terminals);
it no longer does get-or-create.

Before changing it, I checked who relies on the slot existing after a read. Nothing does:
- the two read routes never write into the entry;
- every loop over the map (tunnel, mailbox, messages, removal, instances) reads only the
  terminals in each entry, so an empty slot contributed nothing;
- the writers create slots themselves (`getWorkspaceTerminalsEntry`).

`getInstances` no longer leaves a slot behind for each registered, stopped workspace, and
nothing read one. Tests in `tower-terminals.test.ts`: a path with no slot is answered and gets
none (red without the fix); a path with a slot keeps it. The removal fix (b9a962475) stays as a
second guard.

**(1) `afx workspace remove` takes a name or a path.**

- The name is what `afx workspace list` prints. Tower looks it up with
  `findRegisteredWorkspace`, the lookup `afx send` uses for a workspace whether it runs or not
  (mail from another Tower, grants). `findWorkspaceByAddressName` alone finds only running
  workspaces, and removal targets stopped ones.
- The lookup rides on the existing dry-run check (`name` in the request, `check.named` in the
  answer), through the one injected `tower`, so a test cannot reach a real Tower through a
  second dependency.
- An argument that is absolute or holds a separator is a path, and Tower is asked no name: no
  name holds a separator.
- A name that, from the cwd, also leads to something that exists and is not that workspace is
  refused as ambiguous, saying to pass the full path. So is a name several workspaces answer
  to. Neither is ever picked.
- Both the dry run and `--yes` print the full path first: `Workspace "demo": /…/demo` or
  `Path: /…/demo`.
- `afx workspace stop` takes no workspace argument (it acts on the cwd's workspace), so there
  was nothing to make agree.
- Tests: name (dry run and `--yes`, from another directory), path (and a name agreeing with
  its path), ambiguous (name against path, and two workspaces with one name), unknown. The
  route answers the name. The e2e removes by name against a real Tower's registry.
- Docs: CLI help, the afx skill (×4), `agent-farm.md` (×2), the Site Manager role; skill
  hashes regenerated.

**Phase 9's page lists what the registry and the live terminals say, never a slot.**

Windows, on 7956f4d52:
- **windows-11-arm probe failed.** It installs the published `@cluesmith/codev@3.3.8` from npm,
  not this branch. Tower's PowerShell CIM queries (job check, path canonicalization, orphan
  sweep) each timed out at about 10 s on the ARM runner, so boot took 32.2 s against
  `afx tower start`'s 30 s wait. The second start in the same probe passed, and the previous
  run's arm probe passed.
- **Unit:** one failure, `peer-pipeline.test.ts` › "drains in order against R's own limit with
  C's raised, none refused" (0 of 30 accepted after the fake-clock advance). The same file
  fails the same way on other branches' Windows runs (pir-2036, run 46760548732; pir-2037,
  run 46759934266), on different tests each time. Pre-existing and timing-bound; left running,
  named under Flaky Tests.

## #2042's Windows run on 69c51eb71, and phase 9 starts (2 Dec)

#2042 (on builder/spir-2041):
- **The Windows unit failure was mine.** `spec-2041-machine-scope-readers` compared a map slot
  with the path as written. On Windows, Tower keys an existing directory by its canonical
  spelling, which expands the temp directory's 8.3 short name (`RUNNER~1`). Fixed in
  afd213902: it compares by `workspaceKey()`. Carried to the page branch.
- **The windows-11-arm probe failed again, for a different reason.** This time it was the
  `codexSandbox` section (PIR #2037's): the measurement ran, then its `finally` block's
  `rmSync` hit `EBUSY` on the temp codex install's arm64 binary, still held by codex's sandbox
  helper. Not changed here (codex lane); the one-line fix is offered to the architect. Named
  under Flaky Tests.
- The CI Tower Integration flake in my own test (`spec-2041-site-status.e2e`: the stub codex
  answered at exactly the 10 s timeout and sometimes won) is fixed in 69c51eb71: the stub never
  answers.

Phase 9, the Site Manager pane, on builder/spir-2041-page (cut from 69c51eb71, as directed):
- **Terminal:** `allowImagePaste` (default true), off in the pane. With it off, Cmd+V pastes
  text only, and a native paste is left to xterm. The Terminal's toolbar and mobile-key styles
  moved out of `index.css` into `components/terminal.css`, which `index.css` imports first.
  No other rule targets those selectors, so the dashboard's cascade is unchanged, and the pane
  imports the same rules rather than a copy. `tower.html` uses none of the class names.
- **Bundle:** a lib-mode IIFE plus one stylesheet, under stable names in `dist/pane/`.
  - Target es2022: lowered class fields put esbuild's helpers outside the IIFE, as globals on
    the host page. The bundle's one global is now `codevSiteManagerPane`, checked in a
    browser.
  - Vite insists on a `name` for an IIFE; the entry exports nothing, so nothing is assigned
    to it.
- **Pane URLs are relative** (`./api/site-manager/<action>`). The sdk's TowerClient builds
  absolute `http://host:port` URLs, which would break under `/t/<tower>/`. The socket path is
  built from the page's directory.
- **`/pane/` route:** serves exactly the two names, keyless; anything else 404; other methods
  405. WHATWG URL parsing has already resolved `..` before the route sees the path. Only fixed
  names are served, so no request path reaches the filesystem.
- **Tests live in `apps/web/__tests__/`**, the package's convention, not the plan's
  `src/pane/__tests__`.
- **Playwright:** `playwright.site-manager.config.ts` runs a fresh Tower with the stub Site
  Manager. Phases 10 and 11's suites will match its `spec-2041-*` glob.
  - It reuses the Peers suites' isolation, with its run folder under `socketTempRoot()`.
    Under macOS's per-user temp directory a shellper's socket path passes the 104-byte limit:
    the first run's Site Manager failed with `listen EINVAL`.
  - The teardown ends the stub's shellper, which outlives a stopped Tower by design.
  - A nightly step was added (port 14103).
- **Local `apps/web` tests under Node 26:** 96 failures, all `localStorage` undefined. Node
  26's built-in web storage hides jsdom's. With `--no-experimental-webstorage` all 514 pass.
  CI runs Node 22. Environment, not code.

## 2026-12-02 15:30Z — #2042 gate check: two removal fixes (architect's rulings)

An independent integration review of the whole PR found that removal could break a checkout
outside the target; the architect checked it and ruled two fixes before taking #2042 to the
owner.

- **An outside worktree whose git data the target holds is refused, whatever the flags.** When
  the target holds the repository's common git directory (`git rev-parse --git-common-dir`
  inside it) and a non-prunable linked worktree lies outside it, the old code only added a note,
  and a clean outside worktree let deletion go ahead: that checkout was left on disk with its
  git data gone. The nesting check compares filesystem ancestry only, so it never saw it. Now
  each such worktree is named with how to remove it first: `git worktree remove <path>`, or
  `afx workspace remove <path>` when Tower knows it as a workspace. If the common directory
  cannot be read, that counts as holding it (fail closed). Builder worktrees inside are
  unaffected, and so is a target that is itself a linked worktree (main checkout elsewhere).
- **The existence probe fails closed.** `existsNoFollow` read any failed `lstat` as missing.
  Replaced with `presenceNoFollow`: only ENOENT and ENOTDIR mean missing; anything else is a
  refusal naming the path and its code. Applied everywhere removal probed: the worktree loop, a
  submodule's `.git`, and the argument read as a path when it is also a workspace's name. The
  target's own lstat now takes ENOTDIR as missing too.
- The git-failure tests used a detached worktree outside the workspace as a fixture; it is
  refused outright now, so the fixture moved to `.builders/detached` inside it.
- Spec open point 5 (always refused), `agent-farm.md` (×2) and the afx skill (×4, hashes
  regenerated) list both refusals.

- Windows run 46913645193 on 1bb2207cd: one failure, mine, in the new test "a worktree whose
  existence cannot be checked". On Windows git lists a worktree with forward slashes, so the
  test's injected probe (`p === listed`, a native path) never matched, and nothing was refused.
  The code was right. The test now matches by `workspaceKey` and expects the path as git gave
  it. All other jobs passed: CLI, install verification, both probes.

## Phase 10: the two-pane landing page (2 Dec, on builder/spir-2041-page)

What it does:
- `tower.html` is now a frame: the Site Manager pane on the left, the tabs on the right.
  - Divider: a labelled `separator`. It drags, arrow keys move it, and localStorage remembers it.
  - Below 768 px: one pane at a time, with a labelled switch.
  - `?pane=manager` / `?pane=tabs` show one pane alone.
- Tabs come from a registry (`{id, label, render, onShow, onHide}`).
  - Home is today's page plus one line about the machine, which links to Machine.
  - Machine reads `/api/site` every 10 s while it is shown and the browser tab is visible.
  - The active tab is remembered, with a fallback to Home.
- The status poll feeds the pane (`codevSiteManagerPane.update`). If the pane's script is missing,
  the left pane names `afx manager attach`.

Getting the Playwright suites to run:
- **Workspaces cannot live under the temp directory.** Tower leaves them out of `/api/status`.
  They also cannot live under a `.builders/` path: that is a builder worktree, never a workspace,
  so Playwright's `test-results/` will not do when a builder runs it.
  - They now go under `~/.agent-farm/test-workspaces/<suite>-XXXX/`, the convention the other
    e2e tests use. Each is a fresh `git init`; afterAll stops them and deletes the folder.
  - Nothing else in `~/.agent-farm` is touched: the Towers keep their own state directories.
- **`bash` cannot stand in as an architect.** Tower appends claude's arguments, and bash exits
  with code 2 on them, so the architect crash-looped. `helpers/architect-stub.mjs` (node) prints
  a prompt and waits.
- **The suite read the terminal's frames wrongly.** It read raw socket frames, but each carries
  a type byte (0x00 control, 0x01 data). `recordSockets` now keeps the data frames, byte removed.
- **A workspace's architect terminal is listed by its name** (`main`), not as "Architect".
- **Tab and the terminal.** Tab moves on from where focus was. After a click inside the pane,
  that leads into the terminal, and xterm keeps Tab for the PTY, as every terminal on the page
  does. So test 22 reaches the narrow switch from the top of a page loaded narrow, as a keyboard
  user arrives.
- **Routes that poll.** Routes that `route.fetch()` a polled endpoint are unrouted with
  `ignoreErrors` before the test ends.
- **Playwright's "Page snapshot" in error-context.md can be afterAll's fresh page.** It can show
  a desktop viewport and stopped workspaces that the failing test never saw. Two false leads came
  from it before I noticed.

What the screenshots showed:
- **Workspace names broke at their hyphens.** With the Site Manager beside them, two cards share
  the right pane, and the card header did not wrap: "two- / pane- / alpha". The header now wraps,
  putting Restart/Stop on a line of their own only when they don't fit, as the mobile rule
  already did.
- **The Site Manager's terminal looked blank.** It was not a pane bug: the terminal flushes its
  replay on a timer and draws on a WebGL canvas. A debug run showed the replayed banner after
  about a second, live typing, and the banner again after a reload. The screenshot helper now
  waits 1.5 s before each capture.

Receipts (local):
- `playwright.site-manager.config.ts`: 15/15 (phase 9's pane suite, plus `spec-2041-two-pane` 7/7
  and `spec-2041-machine-tab` 6/6).
- `peers-panel` (its own isolated config): 9/9.
- The 6 codev unit files that read `tower.html`: 28/28. `apps/web` `api-url-resolution`: 11/11.
- `tower-integration`, `tower-cloud-connect` and `pir-1914-ide-link-cloud` run under the default
  config. Its global setup launches the repository root as the workspace, and from a builder
  worktree that is a `.builders/` path, which Tower never lists. Its Tower would also use the real
  `~/.agent-farm`. So they run in CI: `dashboard-e2e.yml`, dispatched on this branch.

### Phase 10 review (iteration 1): codex APPROVE, claude COMMENT

Porch's checks passed first: build, and the full suite in 262 s. CI's `dashboard-e2e.yml` run
46917055402 on 767d02b7d is green: the default config (`tower-integration`,
`tower-cloud-connect`, `pir-1914-ide-link-cloud` among them), decisions, peers and site-manager.
One flake, `spec-823-builder-attribution` N=3, passed on retry; it flakes in all 4 of main's
last nightly runs too, so it is not mine (named under Flaky Tests).

Claude's points, all fixed in place:
- **Pane updates are guarded.** `refresh()` now draws today's page first, then calls the
  pane's `update` inside try/catch. A throw turns the left pane into the fallback, which names
  the error and `afx manager attach`; it no longer skips `render()` and toasts every 5 s.
  Tested with a stand-in pane script whose `update` throws.
- **Home's line marks a stale reading.** When a later `/api/site` read fails, the line keeps
  the last figures and adds "as read at <time>; the latest read failed: <error>". Tested.
- **Generated tab panels take `tabindex="0"`**, so Machine, which has no control of its own,
  is reachable by Tab. Tested in test 22.
- **`logout()` has no caller on main either.** It is pre-existing dead code. Noted here for
  phase 11's parity pass, so it does not look for a control that is not there.

Receipts after the fixes: site-manager config 17/17; the 6 unit files 28/28;
`api-url-resolution` 11/11.

### The refresh at plan-phase:phase_11

The first attempt was refused (receipt-rejected): the execute step found the previous save's
nonce. My write of the new save had failed, because I had edited `.builder-state.md` twice with
`sed -i` after the Write tool last read it, and the Write tool refuses a file changed since its
read. Nothing else wrote the file. I ran the execute step without checking that the write had
succeeded. On the architect's direction it was retried: read, begin, write, execute. For the
review.

## Phase 11: cloud proxy and parity coverage

**Prefix stand-in.** `e2e/prefix-stand-in.ts` is a small local reverse proxy. It serves one
Tower at `/t/<tower>/`, strips the prefix, pipes WebSocket upgrades, refuses anything outside the
prefix or under `/__tower/`, and puts the cloud's CSP and `X-Frame-Options: SAMEORIGIN` on every
answer. I did not extend `helpers/stand-in-relay.ts` (the plan said "where it fits"): that file
is the cloud's half of the Tower-to-Tower wire contract and leaves the browser proxy out on
purpose (its header says so). The stand-in stamps no key, unlike the cloud's tunnel, so every
request must carry its own: the stricter case. That is also why `/ide/` is not checked through
it (a navigation has no key header, and the local `/ide` cookie has `Path=/ide`).
`CLOUD_CSP` now lives there; the phase 9 pane test imports it instead of keeping a copy.

**Test 26** (`spec-2041-proxy-prefix`, 4 tests). From `/t/<tower>/` and from
`/t/<tower>/index.html`, every request and socket the page makes stays under the prefix and
succeeds, checked from both the browser's side and the stand-in's. That covers the pane's two
files, its terminal socket (carrying the stub's output), the event stream, the polls, `api/site`
and `api/peer/panel`. Nothing is refused, nothing goes under `/__tower/`, and there are no CSP
violations or page errors. The Overview link and the terminal links resolve under the prefix and
open through it. A static scan of the page and the pane bundle, as the proxy serves them, finds
no `eval`, no `Function` constructor and no `data:` font. A mutation check (`./api/status` made
absolute) fails the test, so it is not vacuous.
- **Cloud-served detection now has a browser test.** Until now only a unit test read the source.
  A second Chromium maps `stand-in.codevos.ai` to loopback (`--host-resolver-rules`). Under that
  host the page makes no `api/tunnel/` request and draws no cloud control; on localhost it does
  both.

**Parity** (`spec-2041-parity`, test 20 and test 25). Each inventory action not already driven by
the four carried-over Playwright files is driven here **twice: locally and under the prefix**.
Those actions are New Shell (and the shell's full-screen link), Restart (never calls
`api/stop`, #430), Copy path, Stop → Recent → Start, Launch with autocomplete (including the empty
input), and the event stream's toast plus browser notification. Each asserts the request it makes
(URL resolved from the page's own place, method, body) or the URL it opens. Test 25 covers `/` and
`/index.html` (the pane's socket from both, never under `index.html`), `/workspace/<b64>/` with
`?tab=` and `?fullscreen=1`, `/ide/`, and the annotator. The `/ide/` check uses a stand-in IDE
server written into the run's `ide-server.json` for that test only, so the real forward runs.
- **The spec's inventory is wrong in one place.** It says "Recent workspaces: Start, copy path",
  but a recent row has no copy-path control on `main` either; only a running card has one.
  `logout()` has no caller (see phase 10). Both are noted in the test's header, not hunted for.

**Adjacent fix, in place.** The browser notification passed `icon: '/favicon.ico'`. That is an
absolute path, so behind the cloud it leaves `/t/<tower>/`. Tower serves no favicon file either
(keyless, so a 401), so the icon never showed. The line is removed; the notification test asserts
there is no icon.

**Arch docs.** `arch.md` gains Invariant 12 (a NULL `workspace_path` is machine scope, matched in
the mailbox only through `SCOPE_MATCH`) and a subsection under Agent Farm Internals, "The Site
Manager and Machine Scope". The hot tier's `global.db` fact is revised in place, with no line
added: 32 lines, the cap holds.

Two test bugs of my own, caught by running: the per-entry socket baseline was taken after load,
not before navigating; and the IDE cookie mint answers 204, not 200.

### Phase 11 review (iteration 1): codex APPROVE, claude APPROVE

Claude's two minor notes, both taken in place:
- **The font check is no stricter than the CSP.** `font-src 'self'` allows a font file served by
  Tower, so a bare `@font-face` must not fail the scan. `DATA_FONT_PATTERNS` (in
  `prefix-stand-in.ts`, shared with the phase 9 pane test) matches a `data:` font by its type or
  as a `data:` URL inside an `@font-face`. Checked by hand: a self-hosted face passes, and both
  `data:` forms are caught.
- **A pane control is now driven through the prefix.** Restart posts to
  `/t/<tower>/api/site-manager/restart` and the terminal follows the new session under the
  prefix. That pins the plan's "Cloud reach" decision (the control routes are reachable through
  the cloud on purpose).

Its process notes are for PR 2: it opens after #2042 merges, with its base stated explicitly,
the Windows run linked, every check green on the reported head, and the architect asked for the
cloud-staging check. Site Manager suite: 38/38.

## Review phase (2 Dec, ~16:30Z)

- **The page with a real claude Site Manager.** Until now, PR 2's headline criterion ran only with the stub. I ran it once on an isolated Tower (port 54303, its own agent-farm and socket directories, never 4100) with real claude as the Site Manager.
  - The Site Manager came up *running*, readiness known, about 1 s after launch. The last by-hand pass had left its shellper dead, so this was a fresh spawn resuming the stored conversation.
  - Headless Chromium on `/`: the left pane read "Running (claude)." with Stop and Restart, and showed the resumed conversation. The right pane had Home and Machine, with Home selected and the machine line.
  - One socket, `/ws/terminal/<id>`. No page errors. At 390 px the narrow switch showed one pane.
  - Screenshots: `.manual-2041/pw-phase10/real-claude-*.png` (untracked).
  - Torn down: the Site Manager was stopped through the route, then the Tower. No process left.
  - Still open, waiting on the architect: codex (no launches without the go-ahead) and opencode, both for PR 1's attach and whoami and for the page.
- **Review document** written: `codev/reviews/2041-site-manager-a-machine-scope-a.md`.
- **Governance docs.** `arch.md`'s Port System gains the port-resolution order. `lessons-learned.md` gains four Testing lessons and two Architecture lessons, and the #1963 bullet is updated in place: afx now follows `CODEV_TOWER_PORT`. The hot tier is unchanged. The governance tests pass, 34/34.
- **PR 2 is blocked on #2042's merge**, by the architect's standing order. Porch's `pr_exists` check cannot pass until it opens.

## opencode by hand (architect's request, 2 Dec ~16:35Z): it fails before it launches

- **Setup.** Isolated Tower 54313, never 4100, with its own agent-farm directory (`.manual-2041/af-opencode`) and `CODEV_TOWER_SITE_MANAGER_COMMAND=opencode`.
  - Before launching I checked the opencode binary for self-update. opencode 1.4.0 upgrades itself on launch for a patch release (here through brew) unless `autoupdate: false` or `OPENCODE_DISABLE_AUTOUPDATE` is `1`/`true`. The user's config sets neither, so the Tower ran with `OPENCODE_DISABLE_AUTOUPDATE=1`. `sanitizeAgentEnv` passes it through.
- **Result: *failed*, before any spawn.** `site-manager.ts` `withRole()` calls `harness.buildRoleInjection` on every fresh launch, and `OPENCODE_HARNESS.buildRoleInjection` throws "OpenCode is only supported as a builder shell, not as an architect shell…".
  - `afx manager status` and the page's left pane show *failed* with that reason, which is worded for architects, and a Start button. The right pane works.
  - Screenshot: `.manual-2041/pw-phase10/opencode-failed-desktop.png` (untracked).
  - No opencode process ran, no opencode log was written, and the version is still 1.4.0.
- **Why no test caught it.** `spec-2041-site-manager-config` resolves the opencode shell but never builds its launch, and the e2e tests use the stub.
- **Opencode as configured on this machine:** the last-used model is `mlx-local` / `mlx-community/gemma-4-26b-a4b-it-4bit` at `localhost:8090`, where nothing is listening. There is no `auth.json`, so no cloud provider is signed in. Whether starting makes a model call stays unanswered until it launches.
- **Proposed fix:** file-based role injection in the Site Manager's own home: `opencode.json` with `instructions: ['.site-manager-role.md']`, and no role arguments.
- **The architect asked "did the context refresh retry go through?"** Yes: `context_refreshes` acknowledges plan-phase:phase_11 at 15:56:44Z and enter:review at 16:26:00Z.
- Waiting on the architect: which PR takes the fix (#2042, at the owner's gate, or PR 2).

## The opencode fix and rerun (architect's ruling (a), 2 Dec ~16:37–16:45Z)

- **Ruling.** Fix it where the requirement is claimed, on builder/spir-2041, and update #2042.
  - Use file-based injection into the Site Manager's own home, with no role arguments, and a failure reason in the Site Manager's own words.
  - Add a launch test for EVERY harness that builds the real launch.
  - Do not loosen the throw for architects. Do not set opencode's auto-update variable in the product.
- **Fix:** 1177c6cdd on builder/spir-2041, pushed; cherry-picked to the page branch as 873aefe5e.
  - `HarnessProvider.buildDirectoryRoleFiles` (optional). OpenCode implements it, and `getWorktreeFiles` uses the same function, byte-identical.
  - `withRole(shell, args, role, home)` writes the files into the home (`writeHomeRoleFiles` merges a person's `opencode.json`; one that is not a JSON object stops the launch, naming it) and passes no role arguments.
  - A harness whose `buildRoleInjection` throws now gives "the Site Manager cannot run on the X harness, which has no way to take its role. Choose another in ~/.codev/config.json…", with the harness's own error as the cause.
  - `spec-2041-site-manager-launch.test.ts` (10 tests): claude, codex and opencode exactly, a custom harness, the refusal wording, the merge, a non-object file, and architects still refused. There is a row-per-built-in guard. Mutation check: removing opencode's capability fails 3 tests.
  - Spec R2 amended.
  - Checks: neighbouring tests 49/49 and 294/294; tsc clean; the new test type-checks strict; the page branch builds, 225/225.
- **#2042's Windows run:** 46927805488 on 1177c6cdd, dispatched.
- **Rerun on an isolated Tower** (54313, `OPENCODE_DISABLE_AUTOUPDATE=1` on that Tower only), opencode 1.4.0:
  - **start:** *running*, readiness unknown ("the render gate has no screen profile for it"). The home holds `.site-manager-role.md` and `opencode.json`; opencode added `$schema` to that file itself. Its log shows it loaded the home's `opencode.json`.
  - **state:** `afx manager status` agrees with the route.
  - **identity:** the opencode process has `CODEV_SITE_MANAGER=1` and `CODEV_TOWER_PORT=54313`, no `CODEV_ARCHITECT_NAME`, and its cwd is the home.
  - **page:** the opencode composer is on the left: Build agent, "Gemma 4 26B A4B MoE (4-bit MLX)", provider MLX Local, no first-run or update dialog. The pane reads running/unknown with Stop and Restart. No page errors, one socket.
  - **attach:** a PTY at 120x36 got 27 KB of screen (the same composer), then only Ctrl-\. The client detached with exit 0. My first try failed with "no shellper endpoint": my probe lacked the Tower's `NODE_ENV=test`/`AF_TEST_DB`, so it read the wrong database.
  - **stop:** `afx manager stop` reported stopped, and no opencode process was left. The Tower was then stopped, nothing remained, and opencode is still 1.4.0.
  - **Model call at start: none in the log.** It made no session and no prompt. Its process held two HTTPS connections, to Cloudflare 172.67.220.122 and GitHub 185.199.108.153, neither a model endpoint; its model is localhost:8090, where nothing listens.
  - **Not exercised:** whoami by the agent itself, and a turn of conversation. No model answers, and by the architect's order no provider was started or signed in.
  - **Test-layout artefact:** the test home is under this builder worktree, so opencode shows a git branch, and `afx` there would take itself for a builder. A real `~/.agent-farm/site-manager/` is in no repository.
- Review document and `lessons-learned.md` (one more Testing lesson) updated.
- **#2042 green on 1177c6cdd (2 Dec, ~17:25Z).** All 8 PR checks pass. Windows run 46927805488 is green on attempt 2; `spec-2041-site-manager-launch` ran there, 10/10.
  - Attempt 1 failed only `peer-pipeline.test.ts` › "drains in order against C's per-pair limit, none refused…" (0 of 29 accepted). That is the known Windows flake, a different test in the same file again. Only the failed job was re-run, and the whole file passed, 15/15.
  - The pull_request runs for 1177c6cdd were created about 15 min after the push (16:55Z). A query of the Actions API by head SHA did not list them in that window.

## codex by hand (architect's go-ahead 17:49Z; ran 17:51–18:00Z)

- **Before:** codex-cli 0.167.0. `~/.codex/skills/.system` = imagegen, openai-docs, review-agent, skill-creator, skill-installer. App-server daemon releases 0.169.0 and 0.173.0, `current` 0.173.0 (listed read-only). This was sent to the architect before launch.
- **Setup:** an isolated Tower on 54323. Its agent-farm dir is in the scratchpad, in no repository. The driver is `.manual-2041/codex-run/drive-codex.mjs`: node-pty plus @xterm/headless, with no emulator replies forwarded, and keys only to identified screens.
- **start:** *starting*, then *running (codex; readiness not known)* (`no-region-end`, #1858). The process env has `CODEV_SITE_MANAGER=1` and `CODEV_TOWER_PORT=54323`, and the cwd is the home. The home holds only the role file.
- **Update dialog** at each fresh launch (start and restart), 0.167.0 → 0.173.0. Handling: matched exactly, "› 1. Update now" seen selected, Down, "› 2. Skip" seen selected, then Enter. codex shows an "✨ Update available!" transcript box instead. No trust or sign-in screen in the out-of-repo home.
- **whoami by the agent:**
  - The first turn ran `afx whoami` and was refused ("Cannot determine agent identity…"). It was the installed afx 3.3.8, which predates the spec: codex's login shell puts /opt/homebrew/bin ahead of the Tower's PATH. I reproduced that locally with `zsh -lc`, no codex needed.
  - A diagnostic turn showed `command -v afx` = /opt/homebrew/bin/afx, with `CODEV_SITE_MANAGER=1` and `CODEV_TOWER_PORT=54323` present. This branch's afx whoami by path gives `type: site-manager / name: manager / address: manager`. So codex passes the identity through.
- **restart:** a new terminal (3e7f0a43); the old codex and its helper pid exited; the dialog was skipped again.
- **reconnect:** the test Tower was killed and codex 52441 survived. The new Tower reconnected the same terminal and shellper 52426; *running*, readiness not known; attach showed the same session.
- **page:** codex on the left (the notice, welcome, empty composer); the pane reads running/readiness not known with Stop and Restart. No page errors, one socket. Screenshots: `.manual-2041/pw-phase10/codex-live-*.png`.
- **stop:** *stopped*, no codex left; the Tower was stopped; nothing left running.
- **After:** codex-cli 0.167.0, the same five skill names, daemon unchanged, the owner's two daemon processes (19462, 32580) untouched.
- **Model:** GPT-6-Astra medium. 2 turns. The "⚠ 1 warning · f2 to view" footer was not opened.
- **Driver stops (both safe, no key sent):**
  - codex's post-skip notice used words from the dialog list.
  - Its glyph animates (`_`→`─`) and has a hair space.
- **Not changed:** the whoami neither-variable refusal text, which `spec-2041-whoami.test.ts` pins as "today's refusal".

## #2042 merged; PR 2 opened; review phase (2 Dec, 18:39Z on)

- **#2042 merged** with `gh pr merge 2042 --merge --admin`, a merge commit, on head 1177c6c. The architect authorized `--admin` for #2042 only, after branch protection refused a plain merge (it requires 1 approving review). Recorded with `porch done 2041 --merged 2042`.
- **Page branch onto main:** main merged into `builder/spir-2041-page` (2e5346fa3). The thread conflict resolved to the page side, a superset. **PR 2 is #2043**, and its diff shows only the page. Recorded with `porch done --pr 2043`.
- **Porch's review lanes stopped** at first: both exited 1 with "No PR found for branch". `consult --type pr` finds the PR through GitHub's search index (`gh pr list --search head:<branch>`), and #2043 was not in it for about 22 minutes. `pr-exists` uses `--head` (the pulls API) and passed at once. The lanes then ran with porch's exact commands. The defect is written up in the review for the architect to file.
- **Review Tower for the architect:** port 54343, from this branch's build, with a real claude Site Manager.
  - Its agent-farm dir and two throwaway workspaces are under `~/.cache/codev-2041-review/`: alpha running, beta stopped. Tower refuses workspaces under `.builders/`, and hides those under temp dirs.
  - The architect rendered the page there himself: three widths, both tabs, both single-pane URLs, a turn in the left pane, no page errors.
- **Review iteration 1:** codex REQUEST_CHANGES, claude APPROVE. Codex's points were ruled on by the architect:
  - staging is his, and waits on the owner's sign-in;
  - the review doc edit is committed;
  - the screenshots stay local, a recorded departure, because they show a private machine's paths and figures;
  - the history stands: merge commits, cited IDs.

  Claude's minor items are fixed in place: pane `Cache-Control: no-cache`, the not-ready wording, no Machine timer under `?pane=manager`, Home panel `tabindex`, and a stale test-workspace sweep.
- **Memory headline (the architect's fix).** The page and `afx site` showed `os.freemem()`, which is free pages only on macOS, so a Mac at ease looked nearly out of memory.
  - Checked against libuv's source: Node 22's `process.availableMemory()` is the same free pages on macOS; only libuv 1.52 (Node 24) adds inactive and purgeable pages.
  - Now: `kern.memorystatus_level` × total on macOS (matches `memory_pressure`), `process.availableMemory()` on Linux and Windows, and "not known" with the reason on a failed read.
  - Labelled with its basis; the free figure stays on the Machine tab as a detail.
- The review Tower was restarted on the rebuilt branch. The Site Manager's shellper and alpha's survived the restart: *running (claude)*.
- **Final-build checks:**
  - unit tests pass: 52 in codev, including the real-Mac `memory_pressure` check, and 31 in apps/web;
  - the site-status e2e passes, 4/4.
- **Playwright on the final build: test 26 failed once.** The prefix stand-in logged a 502 for `/api/site` that the browser never saw. The page had abandoned the read when the test navigated, and the stand-in recorded its own destroyed upstream as a 502. Fixed in the stand-in: it now records 499, "client closed request", mirroring the page-side `ERR_ABORTED` rule. The suite was then rerun whole for the screenshots.
- **The retaken Machine-tab screenshot showed a regression of mine.** The long "Available to new work, by …" label widened the facts grid's `max-content` column and pushed every figure off-screen. `toContainText` passed regardless. Fixed: the basis is a small line under the label, and the column is `fit-content(18em)`. A `toBeInViewport()` check on every figure was added and mutation-checked. The review Tower showed the broken layout from about 19:17Z until the fix (it re-reads the template on every request).

## The owner's addition: the Site Manager knows what Codev is (2 Dec, 20:05Z on)

- The architect held the push for it.
  - **(1)** The role gains "What Codev is", before the responsibilities, with its facts from the shipped CLAUDE.md template and skills.
  - **(2)** `prepareSiteManagerHome` writes the role and the package's afx and codev skills into the home on every launch, using codev init's `copySkills` with a new `names` filter. A missing skill fails the launch.
  - Spec R2 is amended; docs and skill hashes are updated.
- Launch test: 15/15. Mutation-checked: no skill write fails 8 tests; no section fails 3. The scaffold and init tests are unchanged (22/22).
- **By hand on the review Tower (real claude, fresh session after `afx manager restart`):**
  - "What is Codev, and what is a builder?" was answered correctly from the role, with no tool call.
  - "Which flags does afx workspace remove take?" invoked the afx Skill from its home (`…/site-manager/.claude/skills/afx`), then ran `--help`, and gave the right flags.
  - My transcript waiter watched the old session file, since the restart began a new one; the answers were read from the new transcript.

## #2043 green, approved and merged (2 Dec, 20:45Z–21:37Z)

- **First CI on d8299d035: Unit Tests failed 4 guards.**
  - The new `sysctl` `execFile` lacked `windowsHide`.
  - The repo root's `.codex/skills/afx/SKILL.md` had missed both of this review's afx skill edits; the other three copies had them.
  - Fixed in 7b1f081b2. The whole unit suite then passed locally: codev 11968 tests in 523 files, apps/web 516, the types contracts and tmp-residue.
- **On 7b1f081b2:**
  - all 8 PR checks and Dashboard E2E passed;
  - Windows attempt 1 failed only the two named Windows flakes: peer-pipeline "drains in order against R's own limit…" (0 of 30 accepted), and the spec-1134-whoami schema-19 test, which timed out at 30 s;
  - the rerun of that job passed.
- **The owner approved the merge** ("approve", main-94, relayed by the architect). He also decided that the real cloud proxy check is done on his live Tower straight after install.
- **#2043 merged** with `gh pr merge --merge --admin` on head 7b1f081b2. The admin flag was given for this PR on the same grounds as #2042. Merge commit 8688681b4, at 21:36:41Z.
- Then `porch approve 2041 pr` and `porch done 2041 --merged 2043`. Porch is in verify. The review Tower stays up for the owner.
