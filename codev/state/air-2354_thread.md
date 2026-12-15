# air-2354 thread — fullscreen agent tab through AgentPane, `view=conversation`

## 2026-12-15 — start

- Brief from main received (view=conversation only with fullscreen=1; other values ignored; no notice
  when the view is not available; no new control or setting; never write the per-tab storage key from
  the address; keep PR 2352's lastContentTabId/contentTab).
- Plan:
  - `App.tsx` fullscreen branch: draw the active tab through `renderAgentOrTerminal` with pane
    `'phone'` (the page's one pane, as the mobile layout does), shown; a shell stays a bare Terminal
    (the same function's fallback). `renderTerminal` then has no caller: remove it.
  - Read `view` once from the address with `fullscreen`; pass `opensOn: 'conversation'` to AgentPane
    for the fullscreen tab only.
  - `AgentPane`: `opensOn` held apart from the remembered mode; the person's flip clears it (and is
    remembered as any flip is); the setting turning off drops it without writing.
  - Tests: unit (`App.fullscreen.test.tsx`: nothing mounts before the tab is selected; AgentPane in
    fullscreen; view=conversation opens on the view and writes nothing; off → terminal); Playwright
    at phone and wide width for the three cases.

Next step: implement App.tsx + AgentPane change.

## 2026-12-15 — implementation committed; browser suite written

- Done (commit "[Air #2354] feat: …"): App.tsx fullscreen branch draws through
  `renderAgentOrTerminal(activeTab, wsPath, 'phone', true, undefined, fullscreenOpensOn)`, keyed by tab;
  `renderTerminal` removed (no caller). AgentPane `opensOn` held apart from the remembered choice
  (`opening` state): the person's flip clears it and is remembered; the setting off drops it unwritten.
- Unit tests: `apps/web/__tests__/App.fullscreen.test.tsx` (15). Run them with
  `NODE_OPTIONS=--no-experimental-webstorage` here (Node 26's own localStorage hides jsdom's; CI is Node 22).
  Checked: removing the fullscreen guard's empty-container return fails 6 of them (all 4 guard tests).
- Browser: `packages/codev/src/agent-farm/__tests__/e2e/issue-2354-fullscreen.test.ts`, in
  CONVERSATION_SUITE (runs in dashboard-e2e's "conversation view tests on real Towers" step), phone then
  desktop: (a) architect + toggle, (b) view=conversation (+ setting off after reload), (c) shell.
  `TowerPaneDriver.openFullscreen` added. Pictures with `FULLSCREEN_2354_SCREENSHOTS=<dir>`;
  they go in `codev/reviews/air-2354/`.
- Worktree needed `pnpm install --frozen-lockfile --offline` (0 downloaded) and `npm run build` in packages/codev.

Next step: run it locally
`(cd packages/codev && TOWER_TEST_PORT=14354 FULLSCREEN_2354_SCREENSHOTS=<scratch> pnpm exec playwright test --config playwright.conversation.config.ts issue-2354)`,
fix, copy pictures to codev/reviews/air-2354/, run porch checks, `porch done 2354`, open PR, dispatch
dashboard-e2e on the branch.

## 2026-12-15 — PR #2355 open; CMAP running

- Browser suite 6/6 locally (phone 390, desktop 1280). One fix on the way: the setting-off case first
  used `page.reload()`, which showed an empty page — `useTabs` takes `tab=` out of the address once
  handled (asserted in fullscreen too by `useTabs.decisions-item.test.ts` "keeps other params"), so a
  reloaded fullscreen page has no tab and waits forever. Pre-existing; NOT changed here (looks deliberate
  for the ordinary layout); named in the PR body under "Noticed, not changed". The test now opens the
  full address again.
- Pictures: the shell's own prompt named the machine; the picture step sets `PS1/PROMPT='$ '` first.
  Committed in `codev/reviews/air-2354/` (phone first, then desktop).
- porch done (implement): build ✓, tests ✓ (packages/codev, 538 s). PR #2355 created.
- CMAP (codex, claude) running in background.

Next step: read CMAP verdicts, fix real issues and push; commit this thread; `porch done 2354` (fires
the pr gate, adds the gate-requested commit = gate head); then `gh workflow run dashboard-e2e.yml
--ref builder/air-2354` on that head, wait for it green; then `afx send architect` with Problem / Root
cause / Fix / Testing, pictures, CMAP verdicts and the run. Stop at the gate.

## 2026-12-15 — CMAP done; requesting the pr gate

- claude APPROVE (HIGH): non-blocking notes. Took the doc one (`opensOn` read at mount); named the
  later-tab one in the PR body; misfit hand-back left as is (same as a remembered tab).
- codex REQUEST_CHANGES: only "remove the PNGs under codev/reviews/air-2354/" (AIR no-artifacts). Kept:
  the architect's brief asks for pictures in the review folder; air-2322/air-2335 precedent; no review
  .md written. Rebuttal in the PR body.
- Both consult runs flagged "repository moved": that was my own thread commit during the review
  (thread file only).

Next step: `porch done 2354` (gate-requested commit = gate head) → `gh workflow run dashboard-e2e.yml
--ref builder/air-2354` → wait green → `afx send architect` gate message. Then stop.

## 2026-12-15 — at the pr gate; restart notice

- pr gate requested; PR #2355 recorded. Gate message sent to main (12:4x UTC). Main filed it with the
  owner as main-312 on the Attention page. Main's decisions: the pictures stay (gate evidence main asked
  for, main's decision); the fullscreen-reload fault gets its own issue from main, not touched here.
- Evidence on gate head 7e3c395: dashboard-e2e run 49534832270 success on attempt 1, no flaky/retries
  (conversation step 137 passed vs main's 131); every PR check green. This commit adds only this thread
  entry on top of 7e3c395.
- Restart notice from main (15:33 UTC): committed this entry and pushed once; started nothing.

Next step after resume: read this file; wait for main's one line before any whole suite. Wait for the
owner's word on the pr gate, relayed by main. On approval: `porch approve 2354 pr
--a-human-explicitly-approved-this`, add this thread's last entry, commit+push, then `porch next 2354`
and follow its merge task (merge exactly the head it names, `gh pr merge 2355 --merge`, only after
`codev check pr 2355` reports CLEAR on that head); then `afx send architect "Project 2354 complete. PR
merged. Ready for cleanup."`

## 2026-12-15 — approved; merging

- The owner approved the pr gate at 16:30 UTC (Attention page, main-312: approve), for PR #2355 on head
  a1ea6f3, relayed by main. Recorded with `porch approve 2354 pr --a-human-explicitly-approved-this`.
- No code changed after the gate: the only commits on top of the tested head 7e3c395 are this thread and
  porch's own records.
- Merge: once `codev check pr 2355` reports CLEAR on porch's final head (checks first-run green, nothing
  pending), `gh pr merge 2355 --merge --admin --match-head-commit <that sha>` (--admin only for the review
  rule, per main); then tell main the merge commit.
- Left for main: the fullscreen-reload fault (`useTabs` strips `tab=` in fullscreen too) gets its own issue.
