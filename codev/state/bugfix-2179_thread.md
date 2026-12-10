# bugfix-2179 thread: a batch of fifteen small fixes, one PR

## 2026-12-10, start

Brief from the architect: fifteen issues in the issue's order, one commit and test each, one PR.
Leave out anything that needs a design decision or grows past about 150 lines of product code,
and report it on its own issue. Do not touch files that bugfix-2146 (account dialog),
bugfix-2176 (remove-architect), bugfix-2174 (terminal test leak) or spir-2178 (agent
profiles) change.

Files those builders change (at start):
- bugfix-2146 (uncommitted, wide): tower-routes.ts, first-run-screens.ts, live-agents.ts,
  agent-state/route.ts, render-gate.ts, mailbox-wiring.ts, agent-farm cli.ts, commands
  send/status/inbox/interrupt/reset, db/types.ts, agent-farm types.ts, sdk tower-client.ts,
  builder-helpers.ts, hold-verdict.ts, types agent-state.ts/index.ts/messaging.ts,
  workspace-views BuilderCard/NeedsAttentionList, apps/web machine/reportShapes.ts, afx skill docs.
- bugfix-2176: servers/tower-instances.ts, terminal/session-manager.ts (+ tests).
- bugfix-2174: terminal tests (session-manager, shellper-survive-parent-exit, shellper-tree-teardown).
- spir-2178: nothing yet.

Load at start: 21 (one-minute), above the limit of 18. Reading only until it drops.

## Triage (investigate phase)

| # | Where | Plan |
|---|---|---|
| 2100 | cleanup.ts `stopShellpers`, POSIX `waitForTreeExit` | Fix: record the session's processes (the PTY child sits outside the shellper's group) before the stop, wait on them too, name a survivor as the stopped session's. The second form in the comments (an older build's shellper left running after a Tower upgrade) is not reproduced here; report it. |
| 2137 | git-argv.ts 30 s limit, cleanup's removal | Fix the time limit and the wording; judge the half-removed leftover part by size. |
| 2118 | scripts/local-install.sh | Fix: --prefix, --no-restart, refuse a stale build (stamp written by the build). Test with stub binaries (a real npm install would download). |
| 2117 | tower.ts force-kill branch (`pgrep -f`) | Fix: only shellpers whose socket is in this Tower's socket directory. Test with stand-ins I start; never run the real force-kill. |
| 2128 | lifecycle reporter, agent-state | Likely out: needs a choice of signal and live Claude sessions; agent-state/render-gate are bugfix-2146's area. |
| 2127 | tower-routes.ts `handleTerminalList`, sdk tower-client.ts | Out: both are bugfix-2146's files. |
| 2153 | sign-in-gate.ts / sign-in-screens.ts | Fix: a builder's harness is killed so its launch script resumes it. |
| 2123 | apps/web Terminal.tsx | Fix: a connection without resume gets the full snapshot; reset before painting it (what a fresh mount shows). |
| 2149 | apps/web Terminal.tsx | Fix: `registerOscHandler(52)` (the clipboard addon is not installed, and no downloads). |
| 2097 | apps/web machine/machineCharts.ts, LoadChart.tsx | Fix as prescribed. |
| 2098 | apps/web machine/machineReads.ts | Fix as prescribed. |
| 2151 | apps/web tsconfig for tests | Fix. |
| 2135 | consult/index.ts impl query caller | Fix: phase start from status.yaml history. |
| 2150 | porch checks reuse | Likely out: a feature past 150 lines (recorded results, tree hash, --fresh on two commands, protocol opt-out). |
| 2147 | workspace start, cutover wording, retired env names | Fix the three. |

## Group 1, cleanup and install (done)

- #2100 (commit "Fix #2100"): cleanup records every descendant of each shellper it stops, with
  start times, before the stop; the POSIX `waitForTreeExit` probes those members as well as the
  group, and drops a pid whose start time changed. Checked on a live builder (my own, read only):
  shellper → `bash .builder-start.sh` → `claude`, the agent in a session of its own. The second
  form in the comments (a shellper from before a Tower restart outlives cleanup) is the
  `killSession` lookup that bugfix-2176 is fixing (a reconnected session is keyed by terminal id,
  Tower asks by shellper session id). Written on #2100. Architect ruling: the PR says
  "Refs #2100 (first form: the re-check before the agent has exited)", not Fixes; the issue
  stays open until 2176's fix is on main.
- #2137 (part): cleanup's three git calls run with no time limit, the removal says it is still
  running every 15 s, a killed git call says "timed out after N s". Left out, written on the
  issue: finishing a half-removed folder (git in a folder whose `.git` is gone reads the main
  checkout, so it needs a safety rule first). PR says Refs.
- #2118: `scripts/build-stamp.mjs` (git tree of the working tree, codev/ left out, scratch index)
  written by the codev build; local-install refuses a missing or mismatched stamp unless
  `--allow-stale-build`; `--prefix`, `--no-restart`/`--restart`. Skill docs (four copies) and
  shipped skill hashes updated.
- #2117: the force stop picks shellpers by this Tower's socket directory on both platforms
  (`towerSocketDir`, `shellpersOfTower`). Tested with two stand-in processes the test starts and
  kills; the real force stop never ran.

Every fix was checked failing without it: the product files swapped back to HEAD with the new
tests in place (a script that backs up, swaps, runs and restores, checking the restore).

## Group 2, agent state and terminals list (done)

- #2153: a terminal Tower's registry records as a builder's is a sign-in gate candidate; on a
  positively identified sign-in screen the gate SIGKILLs only the launch script's one child, and
  the script resumes. Tower never relaunches a builder, so it happens once. A builder that never
  got past the sign-in screen has no conversation: its script's resume then fails fast three
  times and it starts fresh with its prompt (the script's existing fallback, about 10 s). Not run
  against a live Claude Code (the gate is tested with recorded screens and a fake process table).
- #2127, #2128 left out, findings on each issue: both need files bugfix-2146 has open
  (tower-routes, agent-state, sdk tower-client, render gate); #2128 also needs a choice between a
  transcript watcher and a screen rule (no hook fires on an interrupt; an early interrupt writes
  no transcript marker).

Load rule changed at 07:48 UTC: heavy work held above a one-minute load of 30 (was 18).

Environment notes: this worktree had no node_modules; `pnpm install --offline --frozen-lockfile`
(store only) and builds of types/core/sdk/artifact-canvas were needed before vitest could run.
Five spec-2104 tests fail here before any build of packages/codev ("Roles directory not found"),
the same at HEAD; porch's check builds first.

## Group 3, web terminal and Overview (done)

- #2123: a reconnect before the first newline writes the whole screen (snapshot) over the old
  one, so the prompt line showed twice. Tower now says on replay-complete whether the replay
  repaints (`{ repaint }`), and the Terminal resets xterm before a repaint over a screen an
  earlier connection drew. Fails in Chromium at the old Terminal: `$ pack my bo$ pack my bo`.
- #2149: OSC 52 writes reach the clipboard, through xterm's own parser hook (the clipboard addon
  is not a dependency, and it answers reads). The architect asked for every bound to be explicit,
  each with a test: only the pane the person is looking at (page shown and focused, pane focused,
  nothing hiding it; a background tab is display:none and, with focus alone, its write DID reach
  the clipboard in Chromium); 1 MiB, dropped whole; reads never answered; plain text only, and a
  selection with a control character (other than tab, LF, CR) dropped whole with a note. The
  architect accepted all four and the control-character rule (dropped, never stripped).
  `macOptionClickForcesSelection` is on, so Option-drag selects on a Mac under a mouse-tracking
  program; the toolbar says so while one tracks.
- #2097: chartTicks drops a first-hour tick that would run into the next (`clearOfNext`).
- #2098: while a quota row says "reading", the Overview reads the usage again in 5 s. The
  Overview e2e (scratch Tower, its own port and dirs) fails without it: rows stay "reading…".
- Browser checks: apps/web Playwright (fixture over a fake PTY socket) and the Machine Manager
  e2e. Screenshots in codev/reviews/bugfix-2179/. The #2097 one is cropped to the chart: the
  page's left panel showed a local node path.

## Group 4, tooling (done)

- #2151: tsconfig.test.json adds __tests__; check-types runs both; CI's web step now runs it
  (it never ran web check-types). 12 errors in 5 test files, each a fixture behind its type.
- #2135: a phase review's file list starts at the commit where porch's status.yaml history first
  shows the previous plan phase done (first phase: the branch base); the base is the merge-base
  with origin's default branch. Fixture repo test with a stale local main and misleading subjects.
- #2147: start names what auto-adopt wrote and how to undo it; cutover's last line names the
  architects Tower holds at sign-in; Tower refuses the Site Manager's old env names. The Tower
  refusal was checked against the built Tower with the check taken out (it started).
- #2150 left out, findings on the issue: past 150 lines, and the prescribed `*.md` ignore list
  would reuse a green result the change made red here (unit tests read CLAUDE.md/AGENTS.md).

Not touched for other builders' files: tower-instances.ts (2176) for adopt itself; cli.ts (2146)
for the force-stop help text.

## Full check and PR

- porch's fix-phase check failed once on a test I had not run: `ws-snapshot-e2e.test.ts` asserted
  replay-complete's old empty payload (a snapshot now says `{ repaint: true }`). Updated in its
  own commit; the second run passed (build 35 s, unit suite 581 s). No flaky test seen.
- #2118's stamp check against the freshly built dist: exit 0 (the build's own outputs do not make
  the checkout look changed).
- The VS Code terminal reconnects the same way and ignores replay-complete: likely the same
  #2123 fault, not reproduced. Filed as #2185 (area/vscode) rather than changed here.

## CMAP round 1 (PR #2187)

- codex REQUEST_CHANGES, one point, real: the POSIX shellper scope test searched the whole
  command line, so another Tower's shellper whose cwd or environment named this Tower's socket
  directory counted as ours (and the #2117 force stop would kill it). Now the config argument is
  parsed and its own socketPath's directory compared exactly. session-manager.ts has its own copy
  of the substring test: left, since bugfix-2176 has that file open (its kill probes the socket
  first, which spares a live shellper).
- claude APPROVE, with points. Taken: the third retired switch (`…_READY_GRACE_MS`); the #2153
  restart now requires `.builder-start.sh` above the harness (without it, a harness started with
  no script would have had its tool-call child killed); the #2098 e2e precondition made a note
  (the usage Tower is shared, so a retry finds the readers warm); small wording fixes. Not taken,
  with reasons in the PR: a cap on the 5 s re-read (Tower bounds each reader's first attempt at
  10 to 20 s, so "reading" ends by itself), a rate limit on OSC 52 writes (each needs the pane the
  person is looking at; a flood does no more than one write).

## CMAP round 2 and CI

- Round 2: codex APPROVE (no issues), claude APPROVE (non-blocking notes; took the #2098 e2e
  wait, now 25 s, and named the husk sweep and machine view in the PR).
- Linux CI failed the #2118 stale-build test (passed on macOS): the stamp copied the real index,
  so git's stat cache hid a same-size edit made in the same second. Fixed by an empty scratch
  index (about 2 s); the test now makes that edit on purpose and fails without the fix everywhere.
- Windows CLI run: doctor-drift's first test timed out at 30 s (the file's four tests take 18 s
  on a passing run of another branch). Nothing in this PR is on doctor's path; watching the rerun.
