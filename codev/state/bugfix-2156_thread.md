# bugfix-2156 thread

Issue #2156: Tower reads and reports decisions (and more) for stopped workspaces. Owner's rule: serve information only on active projects.

## Investigate (2026-12-09)

Reproduced with a scratch script (temp dirs, HOME redirected, no real workspace): `readMachineStatus` over one running workspace and one stopped workspace holding a retired `af-config.json`:

- decisions asked for both; the stopped one answers `decisionsReason: "the codev config could not be loaded: af-config.json is no longer supported…"`
- the git origin asked for both
- the device asked for both, and the stopped path is listed in the volume's `workspaces`

Root cause:
- `servers/machine-status.ts` `readMachineStatus` hands every known workspace path (running or not) to `sources.decisions`, `sources.origin` and `readVolumes`. The decisions read goes `DecisionsParseCache.read` → `configuredDecisionsPath` → `loadConfig`, which throws for a retired config.
- `servers/tower-routes.ts` dispatches `GET api/decisions`, `GET api/decisions/image`, `POST api/decisions/rule` to `decisions/routes.ts` with no running check; `locate()` loads the config first, so a stopped workspace answers `config-error`.
- Web side: `openDecisionCounts` (apps/web machine/decisionsList.ts) takes a stopped workspace's count from `/api/machine`, and `buildMachineTree` gives stopped rows a decisions chip and the group label "· N with open decisions".

Architect rulings (main, 18:40): item 2 settled. For a stopped workspace null `repository`/`repositoryReason` too; a stopped path must not add a volume; list every nullable field in the PR. Load is high: one full suite run at a time; the browser check on a scratch Tower, own port and state dir, invented names.

`MachineWorkspace.decisionsFile` is already `boolean | null`; `repository`, `repositoryReason`, `openDecisions`, `decisionsReason` are already nullable. No type changes, but their meaning widens (null with no reason = stopped).

## Fix (2026-12-09)

- `readMachineStatus` reads running workspaces only (decisions, origin, volume); a stopped one is listed with the five figures null (`NOT_READ_WHILE_STOPPED`). `towerKnownDecisions` renamed `towerRunningDecisions`.
- `isWorkspaceRunning` (tower-instances) shares `getInstances`' predicate (`holdsTerminals`). The three decisions routes ask it (after `instancesReady`, else 503 starting-up) and refuse a stopped workspace `workspace-stopped` (409) before the config loads. The ruling route's words say the ruling was not written; the card keeps the draft.
- `afx machine` prints only a stopped workspace's line. The Tower page's stopped rows lost their decisions chip and the group label its "· N with open decisions": nothing of a stopped workspace is shown.
- Left alone, to name in the PR: a stopped workspace's own `/api/state` still computes `decisionsEnabled` from its config (silently false on a broken config, no error shown). Not in the issue's list.
- Every new test fails on the pre-fix code (reversed the fix's source diff, ran them, re-applied): 13 in codev, 1 in web.
- Local web run: one MachineView mount test fails on this Mac's Node 26 (its own `localStorage` global shadows jsdom's: "reading 'getItem'"); CI runs Node 22. Not the change.

## PR (2026-12-09)

- PR #2158 (fixes #2156). Playwright case passed on a scratch Tower (port 14156, the suite's own run folder, invented names); screenshot kept local at the scratchpad path sent to main.
- Full suite at porch's fix check: build 37 s, tests 496 s, green.
- CMAP round 1: codex APPROVE; claude REQUEST_CHANGES, rightly. I had replaced the old running-or-stopped test by slicing the file from that test to the next named describe, and the slice also took `describe('Spec 2041 — fleet memory')`, `fleetMemory`'s only test. Restored verbatim; the file diffed against main shows only intended removals. Lesson: replace a block by exact match, never by a range ending at a later anchor.
- CMAP round 2 (claude): REQUEST_CHANGES, rightly again. The Tower page's Machine tab (`templates/tower.html`) printed "none (no reason given)" for a stopped workspace's repository. My consumer search had covered `.ts`/`.tsx` only. Fixed ("—", as its Memory cell); a new Playwright case failed on the old template and passes on the new; the whole machine-tab file passes 8/8. A search across every file type then found the afx skill (four tracked copies) describing the old report; updated. Lesson: search for a wire field's consumers in every file type (templates are HTML with inline JS).
- Round 3 (claude) running on the fixed head.
- CMAP round 3 (claude): APPROVE. Its two nits fixed: `SpliceRefusalCode` excludes `workspace-stopped`, and `getInstances`' doc comment is back on it.
- CI on `962572b9f`: Unit Tests failed, `skill-refresh.test.ts` ('lists the current version of every shipped skill'). My afx skill edit (after porch's full-suite run) needed `generate-skill-hashes`. Regenerated (one new hash), test passes. Lesson: a shipped skill edit always carries the regenerated hash history.
- CI failed again on the same test: CI tests the PR merged with main, and main's AIR #2145 had also edited the afx skill, so the merged skill had a third hash. Merged origin/main (clean), regenerated (`d15485db…`, CI's), touched suites and tsc pass on the merged tree. Lesson: regenerate a hash history on a tree that already holds main.
- CI all green on `ed2a0c405`. PR-ready message sent to main; `porch done` reached the `pr` gate. Waiting for the human's decision.
- Architect review (main, 20:40 and 20:44): quiet disk ACCEPTED; /api/state GATED (decisionsEnabled and teamEnabled false for a stopped workspace, config and team not read; terminal list taken from the read /api/state already makes, same holdsTerminals predicate); reconnect's config load ACCEPTED out of scope, named in the PR; one route test through the real predicate (mutating holdsTerminals fails it).
- Found while gating: the Decisions Playwright suites (daily workflow, not per PR) drove never-started workspaces, so my route change would have broken them on main's next daily run. Each workspace now starts with a plain shell, closed in teardown; 18/18 on scratch port 14156, no shellper left behind. Lesson: when a route gains a precondition, search the browser suites for callers that never met it, including suites that run only on a schedule.
- PR #2159 (widget folder, decisionsApi on /api/state) merged first, as the architect asked; merged origin/main. One conflict, the /api/state literal: kept the running gate on teamEnabled and decisionsEnabled and took decisionsApi, a constant (the routes' version, nothing of the workspace), so a stopped workspace answers it too. tsc clean across codev, web, workspace-views, vscode; 665 codev tests and 274 workspace-views tests pass on the merged tree.
- On-demand Dashboard E2E run 48402304212 failed for a CI cache cause (pnpm store restored, node-pty never built); the architect routed it to #2160 (bugfix-2160) and ruled that this PR does not wait on that workflow: local scratch-Tower Playwright runs plus per-PR checks are the evidence. Named in the PR body.
