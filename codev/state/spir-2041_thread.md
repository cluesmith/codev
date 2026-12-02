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
