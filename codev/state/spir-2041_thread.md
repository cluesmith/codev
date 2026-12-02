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
