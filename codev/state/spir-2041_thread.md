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
