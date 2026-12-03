# Review: Site Manager — a machine-scope agent in Tower, and a two-pane Tower landing page

## Summary

This adds the Site Manager, one agent per Tower that belongs to no workspace. It persists like an architect, is addressed as `manager`, and sets up, watches and tears down the workspaces on its machine. Tower's landing page becomes two panes: the Site Manager's terminal on the left, and machine tabs (Home, today's page, and Machine) on the right. The 11 plan phases ship as two pull requests. #2042 (phases 1–8, the Site Manager) is open at its `pr` gate. Pull request 2 (phases 9–11, the landing page) is on `builder/spir-2041-page` and opens once #2042 merges.

## Spec Compliance

Both lists follow the spec's success criteria in order. Where a criterion names harnesses, the note says which ones were run.

### Pull request 1 — the Site Manager (#2042)

- [x] **Starts automatically in machine scope, in `<agent-farm dir>/site-manager/`; `afx status` shows it under the Tower; `afx manager attach` reaches it, verified on claude and codex, and on opencode where installed.** (Phases 3, 4; opencode fixed in the review phase; codex by hand in the review phase)
  - **claude:** met, by hand on an isolated Tower.
  - **opencode 1.4.0:** met after a fix. The first by-hand run, in the review phase, found that an opencode Site Manager never started (see Deviations, "Review phase"). After the fix, on an isolated Tower: start (*running*, readiness unknown, since the render gate has no opencode profile), `afx manager status`, attach and detach, `CODEV_SITE_MANAGER=1` and the Tower's port in its process environment, and stop. Two things were not exercised, because no model answers: its model is a local one that is not running, and by the architect's order no provider was started or signed in.
    - `afx whoami` run by the agent itself.
    - A turn of conversation, and with it whether the role reaches the prompt.
  - **codex 0.167.0:** met. Start, idempotent start, restart and reconnect were verified in phase 4. In the review phase, on the architect's word, the full by-hand pass ran on an isolated Tower whose agent-farm directory is in no repository:
    - **start:** *starting*, then about 45 s later *running*, readiness not known (`no-region-end`, #1858). codex's process has `CODEV_SITE_MANAGER=1` and the Tower's port, and its cwd is the home. codex wrote nothing into the home.
    - **update dialog:** codex showed its update dialog (0.167.0 → 0.173.0) at each fresh launch, start and restart. The driver matched it exactly, moved the selection with Down, confirmed "› 2. Skip" on screen, and only then pressed Enter. codex stayed 0.167.0. No folder-trust or sign-in screen appeared.
    - **attach:** the screen replayed at the attach client's size; detach left codex running.
    - **whoami by the agent:** the agent ran this branch's `afx whoami` and got `type: site-manager`, `name: manager`, `address: manager`. codex passes `CODEV_SITE_MANAGER` and `CODEV_TOWER_PORT` through to the commands it runs. Its first attempt refused, a test-layout artefact: codex runs commands in a login shell, whose PATH puts the installed `afx` 3.3.8, which predates this spec, ahead of the test Tower's. A diagnostic turn showed `command -v afx` = `/opt/homebrew/bin/afx` with the identity variables present.
    - **restart:** a new terminal; the old codex and its helper exited; the update dialog was skipped again.
    - **reconnect across a restart of the test Tower:** codex (same pid) survived the Tower stop; the new Tower reconnected the same terminal and shellper, and attach showed the same session.
    - **stop:** *stopped*, no codex left.
    - Before and after: `codex --version` 0.167.0; `~/.codex/skills/.system` the same five names; the app-server daemon's releases and `current` unchanged.
    - Model: GPT-6-Astra medium. Two turns were sent (the whoami and the diagnostic). The "⚠ 1 warning · f2 to view" footer was not opened.
  - Every built-in harness's real launch is now unit-tested (`spec-2041-site-manager-launch`).
- [x] **Not ready in a fresh home**, reported with `afx manager attach` as the remedy and one notification. Running once answered. (Phase 4) Verified on claude 2.1.334 with the trust prompt. codex 0.167 shows no folder-trust prompt in a fresh non-git directory. The relaunch case (a harness that exits and comes back at a prompt) is covered too.
- [x] **Asked about the machine, it answers from `afx site`**, with disk, each workspace's repository (userinfo stripped), the Codev version and the harness lines. (Phase 6) In the by-hand pass, a real claude Site Manager answered from `afx site`. Under a test Tower, harness lines read "not checked" by design.
- [x] **`afx manager start|stop|restart`** move it between states, are idempotent, and never leave two. (Phase 4)
- [x] **Setup from a repository and tear-down.** (Phases 7, 8) The workspace appears in `afx workspace list` and on the page. Tear-down stops the workspace, reports, and removes only on `--yes`; unsaved work is refused unless `--force`. In the by-hand pass a real claude Site Manager ran the whole cycle. It asked before removing and did not work around a permission denial.
- [x] **`afx send manager` is delivered or held with a reason, and the reply reaches the architect** with a Site Manager header and a working reply line. (Phase 5, `spec-2041-send-manager.e2e` 11/11 on two harness Towers)
- [x] **`afx whoami` in its terminal** reports `site-manager` / `manager`. (Phase 2; by hand on claude)
- [x] **A Tower restart reconnects the same process with its conversation**; no husk; never listed as a workspace. (Phase 3, test Tower and the two-Tower harness; by hand on claude)
- [x] **A harness exit restarts it**, resuming on Claude; the session holder treats its own superseded shellper as its own. (Phases 3, 4; test 15b)
- [x] **`manager` reserved** as a workspace name, an architect name, and a builder or shell id. `afx://<tower>/manager` parses, formats and reads back. Every other remote address still needs a workspace, and `manager` is never completed to `<workspace>:manager`. (Phase 2)
- [x] **Existing installs migrate without loss**, and a migrated database matches a fresh one. (Phase 1, migration v22)
- [x] **No test-helper Tower starts a real-harness Site Manager.** (Phase 3) `spec-2041-test-tower-switch` sweeps every launcher. After the merge of main it caught a new e2e file from #2036 that would have launched a real harness.

### Pull request 2 — the landing page (`builder/spir-2041-page`)

- [x] **Two panes after `afx tower start` with two workspaces: the Site Manager's terminal left, Home right, on claude and codex, and on opencode where installed.** (Phases 9, 10) Met in two halves: Playwright covers the two workspaces with the stub Site Manager (`spec-2041-two-pane`), and in the review phase the page was run once with each real harness, on isolated Towers with no workspaces running. Each time there were no page errors and one socket (`/ws/terminal/<id>`).
  - **claude:** the resumed conversation on the left, Home on the right. The narrow switch worked.
  - **opencode:** its composer on the left (Build agent; Gemma 4 26B A4B MoE, 4-bit MLX, provider MLX Local; no first-run or update dialog). The pane read *running*, readiness unknown, with Stop and Restart.
  - **codex:** the reconnected codex session on the left (its update notice, welcome and empty composer), the pane reading *running*, readiness not known, with Stop and Restart.
- [x] **Machine tab** shows load, memory, disk by volume, per-workspace figures, Codev version and harness lines. Home's one-line summary links to it, and the active tab is remembered with Home as the fallback. (Phase 10, `spec-2041-machine-tab` 6/6) Memory's headline, there, on Home and in `afx site`, is memory available to new work, corrected in the review phase (see Deviations).
- [x] **Always exactly two panes; no workspace inside the page.** Workspace links open where they do today, and the dashboard app is unchanged (its tests pass). (Phase 10)
- [ ] **Every action and link of today's page works, locally and through the cloud proxy at `/t/<tower>/`**; the 7 unit files and 4 Playwright files pass. (Phases 10, 11) Met locally and through `e2e/prefix-stand-in.ts`, which applies the cloud's CSP, `X-Frame-Options` and `/__tower/` refusal (tests 20, 25, 26). The carried-over unit and Playwright files pass, the three default-config files in CI (`dashboard-e2e.yml` run 46917055402). The check through the cloud's real proxy is done on this Mac's live Tower straight after the page is installed there, on #2043's merge (the architect's arrangement, 2 Dec; the review Tower cannot be reached from outside this Mac). Until then this is met against a stand-in, not the real proxy.
- [x] **A workspace set up by the Site Manager appears without a reload.** (Phase 10; the page's existing 5 s poll and SSE)
- [x] **Off or failing to start, the page is fully usable and the left pane says why.** (Phases 9, 10; also when the pane's script is missing or its `update` throws)
- [x] **Tabs, divider and narrow switch work by keyboard; state changes are announced.** (Phase 10, test 22)
- [x] **`?pane=manager` and `?pane=tabs`** each show one pane alone. (Phase 10, test 24a)

## Deviations from Plan

**Two-PR branching.** The plan cut `builder/spir-2041-page` from `origin/main` after #2042 merged. #2042 was still in review when phase 8 ended, so at the architect's direction the page branch was cut from #2042's head (69c51eb71). #2042's later fixes were cherry-picked across. Before PR 2 opens, the branch is rebased onto main once #2042 merges.

- **Phase 1:** none. Two source guards and two v21 migration tests named v22 explicitly.
- **Phase 2:** none. The interim refusals that phase 5 replaced were planned.
- **Phase 3:**
  - Playwright's off switch went in each config's `webServer.env`, not `e2e/global-setup.ts`. Playwright starts the web server before global setup.
  - The on-the-fly reconnect path has no Site Manager branch. It is keyed by workspace, so a machine-scope row never enters it. `startOnce` adopts a leftover row before spawning.
  - The Site Manager starts after the startup husk sweep. Running both at once reaped a just-spawned shellper with `SHELLPER_HUSK_GRACE_MS=0`.
  - Rules added beyond the plan:
    - configured off, a live persisted session is stopped and its row removed;
    - unreadable settings never kill a live session;
    - a second live row is stopped;
    - an alive but unreachable session reports *failed* and is not started twice;
    - the command is checked on PATH before spawning;
    - under a test runner, Tower refuses a real harness without a stub;
    - `sanitizeAgentEnv` strips `CODEV_SITE_MANAGER`.
- **Phase 4:**
  - The architect ruled that *unknown is not not-ready*: a screen the classifier cannot read is *running, readiness not known*. The spec was amended.
  - A reconnect re-watches readiness as a launch, and so does a relaunch after a harness exit (codex's review).
  - Sampling continues every 5 s while readiness is unknown.
  - The action routes answer 200 for a failed start; the state says why.
  - Added: Tower-down `afx manager attach`, and attach resizing through Tower (`POST /api/terminals/:id/resize`). Without that resize fix, Tower's mirror desynchronised and the mail gate misread (measured).
- **Phase 5:**
  - A leaf module, `site-manager-presence.ts`, holds the live terminal id, so the mail path need not import `site-manager.ts`.
  - Mail to an *off* Site Manager is refused rather than held, since nothing would deliver it.
- **Phase 6:**
  - doctor keeps its own sync probes for non-harness dependencies.
  - The userinfo stripper is in `utils/git-origin.ts`.
  - New test switch `CODEV_TOWER_HARNESS_PATH`, so no test Tower runs the machine's real codex.
- **Phase 7:**
  - Launch goes through `POST /api/workspaces/:enc/activate`, the route `afx workspace start` uses, not `/api/launch`. Both call `launchInstance`.
  - The clone runs with `GIT_TERMINAL_PROMPT=0`.
- **Phase 8:**
  - The purge is in `servers/workspace-removal.ts`, and its contract in `lib/workspace-removal-contract.ts`.
  - The route also answers a dry run.
  - Deletion reuses `removeWorktreeDirectory` with new `stayOnDevice` and `checkKinds` options.
  - Additions, each by the architect's ruling and with the spec amended where it applied:
    - Windows links and junctions are removed as links, not refused.
    - Unsent mail from the removed workspace is cancelled: peer outbox and delayed sends.
    - Every afx command resolves its Tower as `--port`, then `CODEV_TOWER_PORT`, then 4100, at call time.
    - A read no longer creates a terminal-map slot.
    - `afx workspace remove` takes a name or a path.
    - At the gate check, two more refusals: an outside worktree whose git data the target holds, and an existence probe that fails closed.
- **Phase 9:**
  - Tests live in `apps/web/__tests__/`, the package's convention.
  - The pane bundle targets es2022, so esbuild's helpers stay inside the IIFE.
- **Phase 10:**
  - Playwright workspaces live under `~/.agent-farm/test-workspaces/`. Tower hides temp-dir workspaces and never lists one under `.builders/`.
  - `helpers/architect-stub.mjs` replaces `bash` as the stand-in architect.
- **Phase 11:**
  - The prefix stand-in is a new file, not an extension of `helpers/stand-in-relay.ts`. That file is the Tower-to-Tower wire contract and leaves the browser proxy out on purpose.
  - The stand-in stamps no key, so `/ide/` is checked locally, not through it.
- **Review phase: the Site Manager on opencode** (#2042, commit 1177c6cdd, carried to the page branch). The architect asked for a by-hand opencode run, and it found that an opencode Site Manager never started.
  - Cause: every fresh launch called the harness's `buildRoleInjection`, and OpenCode's refuses, because it is written for architects, whose directory is the person's repository. Tower reported *failed* with that architect-worded reason before opencode was spawned.
  - Why tests missed it: they resolved the opencode shell but never built its launch.
  - Fix:
    - `HarnessProvider` gains an optional `buildDirectoryRoleFiles`. OpenCode implements it, and its builder `getWorktreeFiles` gives the same bytes from the same function.
    - The Site Manager writes `opencode.json` (`instructions: ['.site-manager-role.md']`) into its own home, which is Codev's directory, and passes no role arguments. A person's keys already in that file are kept.
    - An architect on OpenCode is still refused.
    - A harness that cannot take the role now stops the launch with the Site Manager's own reason.
    - `spec-2041-site-manager-launch.test.ts` builds the real launch for every built-in harness and a custom one. A guard fails when a built-in harness has no row, and the test was mutation-checked.
    - Spec R2 is amended.
- **Review phase (PR 2): memory's headline is memory available to new work** (the architect's fix, 2 Dec). He looked at the page in a browser and found that the figure misleads. Home, the Machine tab and `afx site` showed `os.freemem()`, which on macOS is the free pages alone. macOS keeps those low by design, so a Mac at ease read as one nearly out of memory.
  - Verified per platform before choosing, against libuv's source at the version each Node line bundles, and measured on a Mac:
    - **macOS:** `os.freemem()` is free pages. `process.availableMemory()` is also free pages on Node 22 (libuv 1.51); only Node 24's libuv 1.52 adds inactive and purgeable pages. `kern.memorystatus_level` is the percentage `memory_pressure` prints as "System-wide memory free percentage".
    - **Linux:** `process.availableMemory()` is `MemAvailable`, or a memory-limited cgroup's room.
    - **Windows:** it is `GlobalMemoryStatusEx`'s available physical memory.
  - The headline (accepted by the architect):
    - **macOS:** `kern.memorystatus_level` × total, the same on every Node.
    - **Linux and Windows:** `process.availableMemory()`.
    - **A failed read:** "not known" with the reason, never the free pages in its place.
  - `SiteMemory` gains `available`, `availableBasis` and `availableReason`, in `servers/available-memory.ts`. The Machine tab labels the figure with its basis and keeps the raw free figure as a labelled detail.
  - Tests:
    - on macOS the headline is the level × total and not the free pages;
    - an unreadable level is "not known";
    - Linux and Windows read `process.availableMemory()`;
    - a macOS-only check against the real `memory_pressure`;
    - the e2e and Playwright suites check the field and the page's wording.
  - **Caught in the retaken screenshots:** the first version put the whole basis in the label. The facts grid's `max-content` label column grew to fit it and pushed every figure out of view. The Playwright test still passed, because `toContainText` finds text that is off-screen.
    - Now the basis is a smaller line under the label, and the label column is `fit-content(18em)`, so labels wrap.
    - The Machine test asserts that every figure is in the viewport.
    - Mutation-checked on a reproduction of the original layout (the basis inline at full size, in a `max-content` column), where the assertion fails on the first figure. A weaker mutant, the old column with the basis on its own small line, still kept the figures on screen at 1280 wide, so it proved nothing.
- **Review phase (PR 2): the screenshots are kept local, not attached to the PR** (the architect's ruling, 2 Dec, a recorded departure from the plan). Phase 10's plan said its Playwright screenshots would be attached to the PR. The architect changed that because the images show a private machine's paths and figures (load, memory, disk), and the PR is public.
  - They were retaken on the final head into one folder, kept in the builder's worktree and not committed. The images show:
    - the desktop layout with both panes;
    - narrow, with the Site Manager shown, and narrow, with the tabs shown;
    - each of the pane's five states: running, not ready, stopped, failed and off;
    - the pane's script missing;
    - `?pane=manager` alone;
    - the Machine tab;
    - the Machine tab with its figures unavailable.
  - In their place, the architect rendered the page in a browser himself on 2 Dec, on the review Tower:
    - at three widths (1440, 1024 and 700);
    - both tabs, and both single-pane URLs (`?pane=manager`, `?pane=tabs`);
    - he typed into the left pane, answering the trust prompt, and ran a turn through it (`afx whoami`, `afx site`).

    There were no page errors. If the owner wants images in the PR, he can drag them in himself.
- **Review phase (PR 2): the Site Manager is told what Codev is, and given its skills** (the owner's request, 2 Dec, relayed by the architect: "it should start with a claude.md file or a system that tells it what codev is"). The architect found on the review Tower that the role gave the agent its job and commands but never said what Codev is. Its "Check the afx and codev skills" pointed at nothing: its home held only the role file, and a person's `~/.claude/skills` has none of Codev's.
  - **The role** (`codev-skeleton/roles/site-manager.md`, delivered as before, so it works on every harness) gains a section, "What Codev is", before the responsibilities. Its facts come from the shipped CLAUDE.md template and skills:
    - what Codev is, and the four commands;
    - a workspace and its `codev/`;
    - architects, and builders in `.builders/` worktrees;
    - the shipped protocols, which porch runs;
    - gates as a human's decision;
    - Tower and Codev Cloud;
    - where state lives (`~/.agent-farm/` and its `global.db`, `~/.codev/config.json`, a workspace's `.codev/config.json`);
    - where to learn more.
  - **The skills:** on every launch `prepareSiteManagerHome` writes the role and puts the package's `afx` and `codev` skills into the home, for both providers codev init installs (`.claude/skills/`, `.codex/skills/`).
    - It uses codev init's own `copySkills`, which gains a `names` filter; there is no second copier.
    - The home is Codev's directory, so each launch refreshes the copies, as it does the role.
    - A skill missing from the package fails the launch with the reason, before anything is copied.
    - Spec R2 is amended.
  - **Tests** (`spec-2041-site-manager-launch`): per built-in harness, the home gets exactly the two skills from the package, and with the package's own role and skills, the role carries the section before the responsibilities. The copies are also hash-equal to the package's. Further tests cover an edited copy being refreshed and a missing skill stopping the launch. Mutation-checked: without the skill write, 8 tests fail; without the section, 3 fail, one per harness.
  - **By hand, on the review Tower with real claude** (2 Dec, 20:13Z). Tower was restarted on the build, then `afx manager restart`, which began a fresh session. Its home then held the role, `.claude/skills/{afx,codev}` and `.codex/skills/{afx,codev}`. Two questions were typed into the page's left pane:
    - *"What is Codev, and what is a builder?"* It answered from the role alone, with no tool call: agents under human gates, the one package and its four commands, a workspace and its `codev/`; a builder working one issue in `.builders/<protocol>-<id>/` on `builder/<protocol>-<id>`, spawned by an architect, following a protocol that porch runs, waiting at gates for the person's decision.
    - *"Which flags does afx workspace remove take?"* It invoked the **`afx` skill**, loaded from its home (`…/site-manager/.claude/skills/afx`; the person's `~/.claude/skills` has no Codev skill), then ran `afx workspace remove --help`. It answered `--yes`, `--force`, `-p, --port` and `-h, --help`, with what each does, and `<workspace>` as a name or a directory. That is correct.
    - No page errors.
  - **Not exercised by hand:** whether codex and opencode pick up skills from a home that is not a repository.
- **Review phase (PR 2): claude's minor items, fixed in place.**
  - `/pane/<name>` is sent with `Cache-Control: no-cache`, since its names are stable across versions.
  - The not-ready line no longer implies a prompt Tower cannot see: Tower only knows that no ready prompt appeared in time.
  - The Machine tab's timer does not run under `?pane=manager`.
  - The static Home panel takes `tabindex="0"`, like the generated panels.
  - A Playwright suite removes its own leftover workspace folders from a crashed run (its prefix only, over a day old).
- **Review phase (PR 2): the prefix stand-in no longer records a browser's abort as a 502.** Test 26 failed once on the final build. The stand-in logged `GET /t/stand-in-tower/api/site` as a 502, although the browser saw no failed answer.
  - The page had abandoned that read when the test navigated from `/` to `/index.html`. The stand-in destroys its upstream request when the browser leaves, and it recorded the resulting upstream error as a 502.
  - The page-side recorder already counts an `ERR_ABORTED` as the page's own doing. `/api/site` now also waits on `sysctl`, which widened the window.
  - Now a request whose browser left before its answer is recorded as 499 ("client closed request"), and test 26 excludes it, as it excludes `ERR_ABORTED`. A real proxy failure still reaches the browser and is still caught.

## Consultation Feedback

Lanes: codex and claude, per `.codev/config.json`. No Gemini lane is configured. No `CONSULT_ERROR` occurred.

At the architect's direction, specify iterations 2–4 were run by hand with porch's own two commands. Porch cannot re-run consultation while `spec-approval` is pending (see Methodology Improvements).

### Specify (Round 1)

#### Codex — REQUEST_CHANGES
- **Concern**: what removal does to workspace-scoped `global.db` data → **Addressed**: the purge list is defined; held mail is dismissed and history kept.
- **Concern**: path and race hazards in removal → **Addressed**: symlink and real-path refusals, nesting both ways, a re-check right before deletion.
- **Concern**: "not on any remote" is ambiguous → **Addressed**: defined from local remote-tracking refs, no fetch; no remote means every commit is unsaved.
- **Concern**: setup/removal failure recovery → **Addressed**.
- **Concern**: stale or malformed remembered tabs → **Addressed**; later moot, since workspace tabs were removed at the owner's second review.

#### Claude — COMMENT
- **Concern**: no address-book slot; the address contract is more than the parser; the session holder needs a machine identity; disk dedup; off in test Towers as a requirement; split delivery → **Addressed**: all taken (iteration 1 rebuttal).

### Specify (Round 2, after the owner's first review)

#### Codex — REQUEST_CHANGES
- **Concern**: R6 "same assertions" vs retiring `tower.html`; setup destination cleanup; contracts not concrete; removal assumes a stop left nothing; accessibility → **Addressed**: all five.

#### Claude — REQUEST_CHANGES
- **Concern**: iframe SSE connection limit; mailbox queries never match NULL; launch-scoped readiness and the grace period; the "waiting" name clashes with Spec 1595; `SplitPane` persistence → **Addressed**: all. The iframe point became moot when the owner removed workspaces from the page.

### Specify (Round 3, after the owner's second review)

#### Codex — REQUEST_CHANGES
- **Concern**: "dashboard untouched" vs reusing `Terminal`; removal across mount and reparse points; heading order → **Addressed**.

#### Claude — REQUEST_CHANGES
- **Concern**: setup source could run a command (`ext::`); open point 1's rationale was wrong (the reconcile kills a NULL row); the home must follow `CODEV_AGENT_FARM_DIR`; no `terminalId`; the `/index.html` socket path; image paste → **Addressed**: all. The `ext::` point became the source allowlist.

### Specify (Round 4, after the owner's machine-tabs addition)

#### Codex — REQUEST_CHANGES
- **Concern**: landing-page controls vs PR 1 scope; controls per state; lifecycle tests; stale "five open points" → **Addressed**.

#### Claude — COMMENT
- **Concern**: no route serves the pane bundle; configured off with a live session; `onFileOpen` already optional; not-ready mail reads as "busy"; Machine refresh unbounded; Windows volumes untested; start idempotence → **Addressed**: all.

### Plan (Round 1)

#### Codex — REQUEST_CHANGES
- **Concern**: wrong type files; `copy-dashboard` erases the pane; machine-only config precedence untested; the purge route trusted call order; phase 7 too large → **Addressed**. Phase 7 was split, giving 11 phases.
- **Concern**: the two-PR workflow is not viable → **Addressed in part**. The builder role prescribes cutting the second branch, and `porch done --pr/--merged` records PR 1 without advancing a phase. Stacking versus waiting stayed the architect's call.

#### Claude — COMMENT
- **Concern**: `workspaceTerminals` feeds the workspace list; test 8 unassigned; skill hashes; peer seams; async harness checks; readiness seam; role resolution; pane missing → **Addressed**: all ten points.

### Plan (Round 2)

#### Codex — REQUEST_CHANGES
- **Concern**: shared contracts not in `codev-types`/sdk; harness-check refresh lifecycle not wired; the hot-tier `global.db` fact would go stale → **Addressed**.

#### Claude — COMMENT
- **Concern**: `/pane/` would 401 locally; prefix branch; pane CSS; tunnel metadata and `/api/terminals`; `registerKnownWorkspace`; the harness-check root; null mirror; reserved-names test; `/api/site-manager/*` reach through the proxy → **Addressed**: all nine.

### Phase 1 (Round 1)

#### Codex — APPROVE
- No concerns raised.

#### Claude — APPROVE
- **Concern**: the three machine-scope `continue`s read as permanent → **Addressed**: marked for phase 5, which wired them.
- **Concern**: `'manager'` is hardcoded in the CHECK → **Addressed**: phase 2 builds it from `SITE_MANAGER_ADDRESS`.
- **Concern**: the husk-sweep protection is untested → **Addressed**: a test was added.
- **Concern**: the inbox release throw → **N/A**: unreachable by design.

### Phase 2 (Round 1)

#### Codex — APPROVE
- No concerns raised.

#### Claude — APPROVE
- **Concern**: suite result not recorded; legacy `manager` shell path untested → **Addressed**.
- **Concern**: the address-book state type → **Addressed** in phase 5.
- **Concern**: inbox release gives 500, not 409 → **N/A**: unreachable.

### Phase 3 (Round 1)

#### Codex — REQUEST_CHANGES
- **Concern**: the Site Manager starts concurrently with the husk sweep → **Addressed**: it now starts after the sweep, and the e2e runs with grace 0.
- **Concern**: no rollback after a failed spawn → **Addressed**: rollback plus a fault-injection test.

#### Claude — APPROVE
- Five notes. Four taken: home re-creation on reconnect, conformance assignment form, ordering, and the `isSiteManagerTerminal`/`_live` point, which was settled in round 2.

### Phase 3 (Round 2)

#### Codex — APPROVE
- No concerns raised.

#### Claude — APPROVE
- **Concern**: listings followed `_live` → **Addressed**: a set of ids instead.
- **Concern**: home recreated when off → **Addressed**.
- **Concern**: `CODEV_SKIP_RESUME` untested → **Addressed**.
- **Concern**: reconnect commits on a null `getSession` → **Rebutted**: it cannot be null right after `createSessionRaw`, and the workspace reconcile does the same.
- **Concern**: harness carried into off/failed → **Addressed** in phase 4.

### Phase 4 (Round 1)

#### Codex — REQUEST_CHANGES
- **Concern**: readiness was not re-watched after a harness auto-restart → **Addressed**: relaunch watch, plus e2e.
- **Concern**: Tower-down `afx manager attach` is unsupported → **Addressed**: reads global.db when the connection is refused.
- **Concern**: cold start not measured → **Rebutted**: the plan's measurement is a cold start in a fresh directory, and it was measured (about 0.41 s against a 45 s grace). A first launch after a reboot would need the owner's machine rebooted and a codex launch, both off limits. That case is recorded as not measured.

#### Claude — APPROVE
- **Concern**: `afx attach` treated Tower's 404 as a refusal → **Addressed**.
- **Concern**: a Site Manager reconnected mid-turn for more than 45 s can read *not ready* → **N/A**, recorded under Follow-up Items.
- **Concern**: attach warnings print after raw mode; `stopped` shows during boot → **N/A**, recorded under Follow-up Items.

### Phase 4 (Round 2)

#### Codex — APPROVE
- No concerns raised.

#### Claude — COMMENT
- **Concern**: race in the relaunch baseline → **Addressed**: baseline on `setImmediate`, plus a test that failed before the fix.
- **Concern**: `stopOnce`'s delete is unguarded → **Rebutted**: `deleteTerminalSession` catches its own errors.
- **Concern**: the not-ready toast's CSS class → **N/A**: the page uses the SSE type as its class, as `mailbox-escalation` already does.

### Phase 5 (Round 1)

#### Codex — REQUEST_CHANGES
- **Concern**: `--interrupt` bypasses the render gate to and from the Site Manager → **Rebutted**, and upheld by the architect's ruling. It is the documented operator bypass for every agent, it still writes a row and takes the submit lock, and the owner asked for no permission matrix. The role prompt says the Site Manager does not interrupt an agent unless the person asked.

#### Claude — COMMENT
- **Concern**: the immediate send to an *off* Site Manager said "no live terminal" → **Addressed**: same off message on both paths, with tests.

### Phase 5 (Round 2)

#### Codex — APPROVE
- No concerns raised.

#### Claude — APPROVE
- Two "no action" notes, left as they are.

### Phase 6 (Round 1)

#### Codex — APPROVE
- No concerns raised.

#### Claude — APPROVE
- **Concern**: five minor notes → **Rebutted**, each checked against the code: `byWorkspace` keys always join; deleted directories are dropped earlier; moving `formatBytes` is churn; Windows `.cmd` SIGTERM gives the right answer.

### Phase 7 (Round 1)

#### Codex — COMMENT
- **Concern**: the activate route instead of `/api/launch` → **N/A**: already documented as a deviation.

#### Claude — APPROVE
- **Concern**: git prompts can block the clone → **Addressed**: `GIT_TERMINAL_PROMPT=0`.
- **Concern**: raw `EEXIST` → **Addressed**: it reads as a refusal.
- **Concern**: `~` in the source → **Rebutted**: the allowlist says an absolute path.
- **Concern**: git's stderr can echo a URL to the caller's terminal → **Rebutted**: that is the caller's own terminal, and nothing Tower returns carries it.

### Phase 8 (Round 1)

#### Codex — REQUEST_CHANGES
- **Concern**: a failing `git ls-files --ignored` was skipped silently → **Addressed**: it now counts as unsaved, with a table test over all nine git commands.

#### Claude — APPROVE
- **Concern**: Windows junctions would refuse every pnpm workspace → put to the architect, who ruled to remove links as links, under five conditions. All five were built, and the Windows test ran and passed (run 46889064991).
- **Concern**: double refusal lines; vanishing entries; `console.log` for the report → **Rebutted**: each is correct as it stands.

### Phase 8 (Round 2)

#### Codex — APPROVE
- No concerns raised.

#### Claude — APPROVE
- **Concern**: `fsp.realpath` is not native → **Rebutted**: it calls libuv's `binding.realpath`. A comment was added.
- **Concern**: wrong-way note for a linked-worktree target → **Addressed**.
- **Concern**: file bind mounts → **Addressed**: a comment was added.
- **Concern**: `peer_outbox` not purged → put to the architect, then **Addressed** by the unsent-mail ruling.

### Phase 9 (Round 1)

#### Codex — APPROVE
- No concerns raised.

#### Claude — APPROVE
- **Concern**: no static bundle scan → **Addressed**: a scan of the served bundle and its exactly two files.
- **Concern**: a stale action error → **Addressed**: it clears on a state change.
- **Concern**: `running` with no terminal → **Addressed**: it says it is waiting for its terminal.
- **Concern**: `allowImagePaste` read at connect → **Addressed**: a comment was added.
- **Concern**: `not-ready` drops Tower's reason → **Rebutted**: Tower's reason is the attach remedy, and the terminal is on screen.
- **Concern**: `mount()` throws on a second call → **N/A**: phase 10 mounts once, inside try/catch, and falls back.

### Phase 10 (Round 1)

#### Codex — APPROVE
- No concerns raised.

#### Claude — COMMENT
- **Concern**: the pane's `update` is unguarded → **Addressed**.
- **Concern**: Home's line hides a failed read → **Addressed**.
- **Concern**: the Machine panel is unreachable by Tab → **Addressed**.
- **Concern**: `logout()` has no caller → **N/A**: pre-existing dead code on main.

### Phase 11 (Round 1)

#### Codex — APPROVE
- No concerns raised.

#### Claude — APPROVE
- **Concern**: the font scan was stricter than the CSP → **Addressed**: `DATA_FONT_PATTERNS`.
- **Concern**: no pane control driven through the prefix → **Addressed**: Restart through `/t/<tower>/`.

### Review, PR 2 (Round 1)

#### Codex — REQUEST_CHANGES
- **Concern**: the real Codev Cloud staging check is incomplete → **N/A here**: the architect's. It is done on the live Tower straight after the page is installed there, on merge, and he records it that way. It stays open in Spec Compliance and Follow-up Items until then.
- **Concern**: the review document had an uncommitted edit → **Addressed**: committed (it was this document's search-index defect, written while the lanes ran).
- **Concern**: the screenshots are not attached to the PR → **Rebutted, on the architect's ruling**: they are kept local because they show a private machine's paths and figures (see Deviations).
- **Concern**: the history has a `wip` commit and a cherry-picked probe commit → **Rebutted**. This repository merges with merge commits and keeps history, and rewriting pushed commits would break the IDs this review cites. Neither commit adds anything to the PR's diff beyond the page:
  - the `wip` commit's 9 files are all page files that later phase 10 commits complete;
  - the probe commit changes only `scripts/windows-probe.mjs`, which is identical on main.

#### Claude — APPROVE
- **Concern**: the pane's files are served without cache headers → **Addressed**.
- **Concern**: the not-ready wording claims more than Tower knows → **Addressed**.
- **Concern**: the Machine timer runs under `?pane=manager` → **Addressed**.
- **Concern**: the static Home panel lacks `tabindex` → **Addressed**.
- **Concern**: crashed runs leave test workspaces behind → **Addressed**: a per-suite sweep of stale folders.

## Lessons Learned

### What Went Well

- **Making the type change a compile error found the consumers.** `AddressAgent` gained `{ kind: 'site-manager' }` with no `name`, so every `.name` read failed to compile until it was narrowed. `WorkspaceAgentAddress` then typed the paths that only make sense inside a workspace. No consumer was found by grep alone.
- **Structural tests caught real bugs three times.** In each case the code was wrong, not the test:
  - the mailbox writer registry: `dismissHeldWithKeyPrefix`, then `dismissHeldForWorkspace`;
  - the Windows console-spawn guard: `windowsHide`, once `lib/claude-cli.ts` became reachable from Tower;
  - the test-Tower switch sweep: main's new e2e from #2036 would have started a real harness.
- **A machine-scope NULL with explicit reader branches,** rather than a sentinel path or a separate table. The husk sweep needed no change, and the reader audit in phase 1 listed every place that needed one. Mutation checks made the reader tests prove something.
- **The by-hand pass with a real claude Site Manager** found a real bug that no test had: a path only read through `/api/overview` became a "workspace" for removal. It also showed the role prompt working. The Site Manager asked before deleting, did not work around a classifier denial, and kept notes.
- **The owner's reviews simplified the design.** Removing workspace tabs and iframes and keeping `tower.html` as the page cut a 2,300-line port to a small pane. All 11 existing landing-page test files stayed valid.

### Challenges Encountered

- **The phase 8 suite wrote to the live Tower's `~/.agent-farm`** (2026-12-02, 12:12–12:17 UTC). Moving `siteManagerHome` into the identity module made `vitest-setup.ts` import codev-core before it pinned `CODEV_AGENT_FARM_DIR`.
  - Why: static imports are hoisted, and `AGENT_FARM_DIR` is a module-level constant read once.
  - Effect: `cloud-config.json` was written and deleted, so the live Tower lost its cloud registration. `machine-id` was rewritten, and 37 characters of `local-key` were printed into a check log. The log was redacted.
  - Fixes: `utils/site-manager-home.ts`, and `helpers/agent-farm-guard.ts`, which fails setup or the test whenever the directory in use is the developer's real one. It is tested by child vitest runs.
- **The phase 4 codex incident.** My PTY driver waited for a line starting `›` and matched codex's "› 1. Update now" instead of its composer. It typed Enter, which upgraded the global codex 0.167.0 → 0.173.0. codex's own app-server daemon also self-updated when codex launched.
  - I restored 0.167.0 on the architect's order.
  - Standing rules since: a driver sends no key to a screen it has not positively identified, and no codex launches without the architect's go-ahead. The codex by-hand checks ran in the review phase, once the architect gave it.
- **afx ignored `CODEV_TOWER_PORT`.** A Site Manager on a test Tower would have sent `afx site`, `workspace setup` and `workspace stop` to the live Tower on 4100. Found before the by-hand pass, and fixed in this project by the architect's ruling.
- **Windows.** The first run of this branch's tests on windows-latest had 49 failures, all in tests never run there before:
  - `GIT_CONFIG_GLOBAL=os.devNull` is `\\.\nul`, which git cannot read;
  - `os.homedir()` reads `USERPROFILE`;
  - 8.3 short names expand only for paths that exist;
  - CRLF checkouts;
  - an open database handle at cleanup (EBUSY);
  - git lists worktrees with forward slashes.

  All fixed. Later Windows runs are green apart from the named flakes.
- **The refresh at plan-phase:phase_11 was refused (receipt-rejected).** I had edited `.builder-state.md` with `sed -i` after the Write tool's last read. The Write tool then refused to save, and I ran the execute step without checking the save had landed, so it found the previous nonce. It was retried as read, begin, write, execute. Recorded at the architect's request.
- **Playwright's `error-context.md` "Page snapshot"** can be the `afterAll` hook's fresh page, not the failing test's page. It gave two false leads in phase 10.
- **opencode was claimed and never launched until the review phase.** R2 names it, the config tests resolved it, and eleven phases of review approved it. The first real launch failed before spawning (see Deviations, "Review phase"). The by-hand rerun then needed three precautions:
  - opencode 1.4.0 upgrades itself on launch for a patch release, through its install method (brew here), so the isolated Tower set `OPENCODE_DISABLE_AUTOUPDATE=1`, on that Tower only;
  - the attach probe sent only the attach client's own detach key;
  - the test home sat inside this builder worktree, which makes `afx` there take itself for a builder, so the identity was checked in the process environment instead.

### What Would Be Done Differently

- **Run the e2e files that read a changed output before opening the PR.** Phase 2 changed `afx workspace list`. `cross-workspace-addressing.e2e` expected the old output, and porch's checks do not run e2e suites, so CI found it.
- **Run a new test file on Windows during its phase,** not at the end of the PR: `gh workflow run windows.yml -f filter=spec-2041`. Most of the 49 failures were fixture assumptions that one early run would have shown.
- **Write any PTY driver as positive identification from the start,** with no free-form typing step.
- **Launch every harness a requirement names, once, in the phase that builds the launch.** A unit test of the resolved shell is not a test of the launch.
- **A test Tower's PATH does not reach an agent's commands.** codex runs them in a login shell, which rebuilds PATH from the person's profile, so a by-hand check of a branch's `afx` names it by path, and checks `command -v afx` first.
- **A screen match on a TUI should allow for its decoration.** codex's update notice animates one glyph (`_`, then `─`) and puts a hair space (U+200A) before its text. An exact-text match stopped the driver safely twice; it never sent a key on the strength of it.
- **Check that a save succeeded before running a step that depends on it.**

### Methodology Improvements

- **Porch has no re-review path while a gate is pending.** `porch rollback` to the current phase is refused, so after the owner's spec changes the consultations were run by hand with porch's own commands. A `porch reconsult <id>` that re-runs the phase's lanes into the next iteration's files would make that a supported path. The architect asked that this be recorded.
- **Porch's checks do not run the e2e suites** (`e2e_tests` is skipped in this repository's config). A PR that changes a CLI's output needs a targeted e2e step, or a porch check that runs the e2e files touching the changed commands.
- **The two-PR shape under one porch project worked.** `porch done --pr/--merged` recorded #2042 without advancing a phase. Stacking the second branch on the first PR's head, with fixes cherry-picked across, was the architect's call and held up. The plan template could name this option.

## Architecture Updates

- Routed: cold — `codev/resources/arch.md` Invariant 12: a NULL `workspace_path` is machine scope. Readers filter or branch on it; the mailbox matches scope only through `SCOPE_MATCH`; the live handle is never in `workspaceTerminals`. (Phase 11)
- Routed: cold — `codev/resources/arch.md` Agent Farm Internals, new subsection "The Site Manager and Machine Scope (Spec 2041)": session, state, identity and addressing, routes and commands, landing page. (Phase 11)
- Routed: cold — `codev/resources/arch.md` Port System: which Tower an afx command reaches (`--port`, then `CODEV_TOWER_PORT`, then 4100, resolved at call time by `agent-farm/lib/tower-port.ts`, never a quiet fallback). (This review)
- Routed: hot — `codev/resources/arch-critical.md`: the `global.db` fact was revised in place to say a NULL `workspace_path` is the Site Manager's machine scope, which readers must filter or branch on. No line was added; the file stays at 32 lines, inside its cap. No demotion was needed. (Phase 11)

## Lessons Learned Updates

- Routed: cold — Testing — a setup file's environment pin holds only if nothing it imports reads that variable at import time. Static imports are hoisted, and this incident wrote to the live Tower's state. Guard the real directory itself, not the import order.
- Routed: cold — Testing — a PTY driver sends no key to a screen it has not positively identified: a prefix match on `›` chose "Update now" and upgraded the machine's codex.
- Routed: cold — Testing — Playwright's `error-context.md` page snapshot can come from `afterAll`'s fresh page.
- Routed: cold — Testing — Windows fixtures: `os.devNull` as `GIT_CONFIG_GLOBAL`, `USERPROFILE`, git's forward-slash worktree paths.
- Routed: cold — Testing — updated in place the #1963 bullet that said `afx spawn` and porch always reach :4100. They now resolve `CODEV_TOWER_PORT`, so an isolated harness can point them at its own Tower.
- Routed: cold — Testing — test the launch a harness gets, not only the shell that resolves: build the real command, arguments and role injection for every harness, with a row-per-harness guard.
- Routed: cold — Architecture — making a key nullable to add a scope means auditing every reader and writer (`= ?` never matches NULL). Hold the match to one predicate with a structural test, and shape the new type so that consumers fail to compile.
- Routed: cold — Architecture — a read route must not create state: get-or-create on a read turned a path someone only asked about into a removal target.
- Routed: cold — UI/UX — `toContainText` passes for text pushed out of view; for a layout that a long label or value can break, assert `toBeInViewport()` on the figures and look at the screenshot. (This review: the memory label pushed the Machine tab's figures off-screen.)
- Routed: cold — Architecture — a machine figure's meaning differs by platform and runtime version: `os.freemem()` on macOS is free pages only, and so is `process.availableMemory()` under Node 22. Verify each platform from source before making a figure a headline, and label it with how it was measured. (This review, the architect's finding)
- No hot-tier change: `lessons-critical.md` is at its cap (10). None of these is more cross-cutting than the entries there, and they are covered by the guard and tests this project added.

## Flaky Tests

- `packages/codev/src/agent-farm/__tests__/e2e/spec-823-builder-attribution.test.ts:193` (N=3 sibling architects). Failed once in `dashboard-e2e.yml` run 46917055402, then passed on retry. It fails in all 4 of main's last nightly runs too.
- `packages/codev/src/agent-farm/__tests__/peer-pipeline.test.ts`, native Windows only. One failure: "drains in order against R's own limit with C's raised, none refused" (0 of 30 accepted after the fake-clock advance). The same file fails the same way on other branches' Windows runs (pir-2036 run 46760548732, pir-2037 run 46759934266), on different tests each time. It failed again on #2042's head 1177c6cdd (run 46927805488, attempt 1: "drains in order against C's per-pair limit, none refused…", 0 of 29 accepted); the re-run of that job passed the whole file.
- `packages/codev/src/commands/porch/__tests__/bugfix-1853-check-output.test.ts` ("prints the end of the output…"). It assumes stdout arrives after stderr, but two pipes are not ordered. Failed once on #2042's first CI run; passes 5/5 locally.
- `packages/codev/src/agent-farm/__tests__/spec-1134-whoami.test.ts`, native Windows. Timed out once, when the whole file ran about twice as slow as baseline; it did not recur.
- The windows-11-arm install probe in `windows.yml`. Not tests, but it failed twice, each time on the published `@cluesmith/codev`, not this branch:
  - Tower's PowerShell CIM queries timed out, so boot took 32.2 s against a 30 s wait;
  - the `codexSandbox` section's `rmSync` hit `EBUSY` on a binary codex's sandbox helper still held. The one-line fix was offered to the architect.

## Follow-up Items

- **An outdated codex asks about updating at every Site Manager start.** codex 0.167.0 shows its update dialog at each fresh launch; the person answers it in the left pane. Codev leaves it there, as with opencode's self-update.
- **An agent's shell finds `afx` through the person's login shell,** not through Tower's PATH. With one Codev install that is the same `afx` Tower runs; with two installs the agent may run the other one.
- **opencode, as a Site Manager, in this version:**
  - **Self-update.** A Tower-started opencode updates itself as any opencode does: patch releases are installed on launch, through its install method, unless the person sets `autoupdate: false` in their opencode config or `OPENCODE_DISABLE_AUTOUPDATE`. Codev leaves that setting to the person.
  - **Readiness and mail.** opencode has no render-gate profile, so its readiness reads unknown and `afx send manager` holds `no-profile` (pre-existing for any opencode agent).
  - **Model call at start: none.** opencode's log for the by-hand run shows no session created and no prompt; its process held two HTTPS connections, to a Cloudflare and a GitHub address, neither a model endpoint. This comes from the log with no model answering. A first turn's cost, and whether the role reaches the prompt, could not be exercised.
  - **whoami.** `afx whoami` run by the agent itself was not exercised.
- **Cloud staging:** check PR 2's page through Codev Cloud's real `/t/<tower>/` proxy. **The owner's decision, 2 Dec** (with his approval of #2043, Decisions hub main-94): the check is done on his live Tower straight after the page is installed there, on #2043's merge. That answers codex's remaining review point (a). The architect does it and records the result.
- **Defect, for the architect to file: a PR looked up by branch waits on GitHub's search index.** `consult --type pr` finds the PR with the `pr-search` forge concept, `head:<branch>`, which `pr-search.sh` runs as `gh pr list --state all --search`. That is GitHub's search index, not the pulls API.
  - What happened: #2043 opened at 18:41:38Z and was not in the index until 19:03Z, about 22 minutes. Its number and title words found nothing either. In that window porch's review step stopped: both lanes exited 1 at once with "No PR found for branch: builder/spir-2041-page", and wrote no output.
  - Meanwhile porch's own `pr_exists` check passed in 0.6 s, because `pr-exists.sh` uses `gh pr list --head <branch>`, the pulls API.
  - The same dependency: `codev check worktree` (`head:<branch>`), `afx cleanup` (`head:<branch> is:merged` and `is:open`), spawn's collision guard (`in:body #<issue>`), and `consult` from architect context (`findPRForIssue`).
  - Likely fix: look a branch's PR up with `--head` (GitLab: `glab mr list --source-branch`), as `pr-exists` does, and keep search only for queries that need it. A `consult --pr <N>` override would also unblock a builder in the meantime.
  - The review ran with porch's exact commands once the index caught up; nothing was done by hand.
- **Cross-Tower delivery to `manager`:** `afx://<tower>/manager` parses and is reserved, but sending to it needs a peer-contract revision.
- **A client that resizes a shellper directly still desynchronises Tower's mirror.** Both attach paths now resize through Tower; any other client should too.
- **Read `AGENT_FARM_DIR` at call time.** codev-core would offer `agentFarmDir()` instead of a constant read at import, removing the import-order hazard behind the phase 8 incident. About 15 call sites, plus the `vi.mock` factories that replace the constant. The guard stays either way.
- **codex's "Update available" dialog reads as unknown** (`no-region-end`), and Tower-started codex architects and builders meet it too. Related to #1858.
- **A Site Manager reconnected mid-turn for more than 45 s after a Tower restart** can read *not ready*, with folder-trust wording, until the turn ends.
- **Minor attach issues:**
  - the warn and error lines print after raw mode, among the harness's screen;
  - `stopped` with "Tower has not started it yet" shows during Tower's boot.
- **Spec inventory error:** the spec lists "Recent workspaces: Start, copy path", but a recent row has no copy-path control on main. `logout()` in `tower.html` has no caller and is pre-existing dead code.
- **Adjacent fix shipped in PR 2:** the browser notification's `icon: '/favicon.ico'` was absolute. It escaped `/t/<tower>/`, and Tower serves no favicon (a keyless 401), so the icon never showed. The line is removed.
- **Local `apps/web` tests under Node 26** need `--no-experimental-webstorage`: Node's built-in web storage hides jsdom's `localStorage`. CI runs Node 22.
