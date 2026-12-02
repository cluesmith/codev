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
