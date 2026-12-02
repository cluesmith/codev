# aspir-2045 — the Tower page's right panel as a Site view

Issue #2045. ASPIR, strict. Builds on Spec 2041 (#2042, #2043).

## Specify — 2 Dec 2026

- Read the architect's mockups (`tmp/site-panel/` in the main checkout, not in the repo) and the
  2041 prior art: `tower.html`, the pane bundle, `/api/site`, the overview, the SDK attention
  helpers, the VS Code Agents tree, the Decisions view.
- Six design questions went to the architect early; all answered the same hour.
- **The design changed mid-spec.** The owner, seeing the first design: "can we do everything
  through decisions? What's a gate?" The top list is now **decisions only**: every unruled item
  under `## Open` of every running workspace's Decisions file, ruled in place through the
  Decisions tab's own components and route. Gates are a neutral chip on the builder row; the
  diamond means only "Asking" (needs-input); a dead agent is the dash, "Exited".
- The architect added two report fields for the cloud's page: per workspace `decisionsFile`,
  `openDecisions`, `decisionsReason`; per builder agent `spawnedByArchitect`, in `SiteStatus`
  (`/api/site`, `afx site --json`).
- Accepted by the architect: two light reads beside `/api/site` (agents; decisions cached by
  mtime, polled every 2 s only while the Site tab is visible, since Tower has no change signal for
  the file); the ruling form is the tab's (word, comment, Submit), not one-click buttons; Peers
  moves to the Machine tab; PR chip without checks (no cache holds them); the toast-per-event bug
  on the landing page fixed in place; `?tab=decisions&item=<id>` added to the dashboard.
- Found while reading: the landing page toasts every `overview-changed` broadcast, i.e. every
  agent state change. Fixed in this project (R15).

## Plan (2 Dec)

- Spec review (codex, claude): both REQUEST_CHANGES, every point taken (failure states R13a, workspace-scoped
  decision identity, held drafts at the top of the list, complete ordering, malformed-file lines, icons on
  rows with no terminal, cache re-parse for date-less stamps, full `## Open` served for reconciliation,
  activity time = now while working, R10 anchor/timing, Spec 2041 amended by name, R19a inert content).
- Architect accepted both calls made after review and added: the stopped group's own line counts
  stopped workspaces with open decisions.
- Measured before planning: pane bundle 191,826 B gzip today; React Aria Tree ≈ 48 KB gzip; markdown-it +
  DOMPurify (the shared Decisions card's renderer) ≈ 63 KB gzip; Lucide ≈ 2 KB. Expect ≈ 320 KB gzip.
- Found while planning: Tower serves `blocked` ahead of the agent's own activity, so a gated builder's
  state is read from the raw facts on the same row (new SDK helper). The pane bundle may add only one
  global (2041 test), so the Site view hangs off `codevSiteManagerPane.site`. Without the pane script the
  Site tab cannot render (R19 puts it in the bundle); Machine still works.
- Tower's `/ide/` forwarding has no folder allow-list, so a builder worktree as IDE folder (R11) is
  expected to work; the real workbench check needs the architect's go-ahead.
- Plan review (codex, claude): both REQUEST_CHANGES, all taken (see 2045-plan-iter1-rebuttals.md). Architect
  rulings during review: bundle cost accepted; an escape hatch in tower.html itself (running workspaces
  linked, stopped with Start) when the bundle is missing or fails (R19b); pane files under ?v=<hash>
  answered immutable, gzip once per version with Vary, NO 304 and NO 204 anywhere (the cloud proxy cannot
  pass them) (R19c); decision images under the cloud's img-src without blob: are the cloud's fix, here the
  card's existing "Image not loaded" note stands in and a stand-in test records it. Plan now 9 phases.

## Implement

- phase_1 (contracts, SDK helpers): done. Deviations from the plan's sketch, both deliberate:
  `isSiteFinishedBuilder` takes an object and checks `protocolPhase` too (display `phase` prefers the
  plan-phase id, so it would never read `verified`); `siteActivityState` returns a reading object
  carrying `needsInput` (rows need "wants permission: …"). Every gated state is aged from
  `activityAt`, else the gate's `since` (codex/claude review). `SiteDecisionsWorkspace` gained
  `filePath` so an unreadable file still names its path. For phase 4: the site read omits
  `ruledMarkdown`, so `useRulingState`/`DecisionCard`/`reconcile` must be typed on
  `Pick<DecisionsDocument, 'path'|'version'|'items'|'problems'>`, not the full document.
- Flaky (pre-existing, reported): `bugfix-2021-codex-isolation` › "runs the bundled CLI through its
  launcher" timed out at 5 s under the full unit suite; passed on re-run.
