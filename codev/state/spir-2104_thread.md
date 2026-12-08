# spir-2104 thread — afx workspace export / import

## 2026-12-08 — Specify

- Spawned strict SPIR; third project of the review trial (one spec round, one plan round, no
  per-step code review). The architect wrote `.codev/config.local.json` and
  `.codev/protocols/spir/protocol.json` on purpose; untracked, not to be committed or touched.
- Read the architect's brief on #2104 and the linked issues (#2102, #2047, #2108, #2106, #1723,
  #1620). No prior export/import work in PRs, issues or history.
- Findings that shaped the spec:
  - Resume depends on the transcript existing under `~/.claude/projects/<encoded path>`; without it
    `main` silently starts fresh (id overwritten) and sibling architect rows are **deleted** on
    start. So import must land conversations before rows.
  - `afx workspace stop` deletes builder rows; a stopped workspace exports none (worktrees still
    travel).
  - The cron scheduler fires tasks of every registered workspace, running or not: a copy would
    double-fire crons without a hold.
  - Only Claude Code resumes in Codev; Codex/OpenCode start fresh; Gemini harness retired.
  - Peer relay carries 48 KiB text messages only — the reason #2106 is argued out as its own
    project.
- Device-code shape for headless connect sent to the architect; the service side agreed it with
  changes (no `reauth` in step 1; expiresIn 900, interval 5; userCode format; 429/Retry-After;
  invalid_request; token lives 10 min; 404 until the service ships). Written into the spec as the
  contract; tell the architect before changing any field.
- Two owner questions put, not decided: Q1 trust/onboarding flags (T1–T4), Q2 which side is live
  at cutover (L1–L4).

## 2026-12-08 — Spec review round (trial: one round)

- Codex and Claude both REQUEST_CHANGES (high confidence). All points taken except Codex's "Q1/Q2
  unresolved", which is the owner's by the architect's instruction. Main changes: per-session
  conversation selection by recorded `cwd` (fail closed); refuse a symlinked workspace path; Row
  validation contract (I2a); disk check on computed size; import refuses an existing conversation
  *folder* (builder resume picks newest transcript, #1145 class); C8 — a session-capable sibling
  architect with no carried transcript is not imported (Tower would prune it); checksums over written
  bytes and Codev writes/reads the tar itself; cron carries only `task_name` + `enabled`; C5/C7
  scoped to copy state.
- Rebuttal: `codev/projects/2104-afx-workspace-export-import-mo/2104-specify-iter1-rebuttals.md`.
- At spec-approval gate. Waiting for the owner's rulings on Q1 (trust flags) and Q2 (cutover).

## 2026-12-08 — Spec approved; plan written and reviewed

- Owner's rulings: Q1 → T4 "carry" (main-151), Q2 → L1 "rehearse" (main-152), headless connect split
  to its own builder on #2108 (main-153). Spec approved with frontmatter and the gate recorded.
- Plan: 12 phases, each one commit. In order:
  1. state;
  2. archive library;
  3. export selection;
  4. the export command;
  5. import validation and route;
  6. the import command;
  7. labels, cron hold and cutover;
  8. send refusal, resume warning and removal;
  9. the trust offer;
  10. first-run screens (#2047);
  11. sign-in gate (#2102);
  12. E2E-1 and docs.
- Migration: written as v24, but **taken at the next free version at merge time**, because #2108
  and possibly time reporting may add one too.
- Found in code: `setArchitect`/`setArchitectByName` use `INSERT OR REPLACE`, which would wipe
  `imported_from`. Phase 1 converts them to `ON CONFLICT DO UPDATE`.
- Plan review (one round): Codex and Claude both REQUEST_CHANGES, and every point was taken. The
  biggest changes:
  - one file descriptor for both archive passes, with extraction re-validating;
  - a root-injected `readSourceIdentity` in place of `readCloudConfig`;
  - wire types in `codev-types`;
  - the Playwright tests routed through `SITE_MANAGER_SUITE`, so the isolated config runs them and
    never the live Tower;
  - the any-entry-under-a-symlink refusal;
  - E2E-1 now runs `afx spawn --resume` and checks the imported worktree works.
- Rebuttal: `codev/projects/2104-afx-workspace-export-import-mo/2104-plan-iter1-rebuttals.md`.
- At the plan-approval gate.

## Implement — Phase 1 `copy_state_db` (2026-12-08)

- Plan-approval approved by the human (main-157), relayed by architect main; I ran porch approve.
- Context refreshed at the implement boundary; resumed from `.builder-state.md`.
- PR #2115 (time reporting) landed on main and took migration v24, as the architect told me at
  11:20. Merged `origin/main` (cf5f96b31) in before writing anything, so the migration is written
  as **v25** directly. If #2108 lands a migration first, renumber again at merge.
- Delivered: `workspace_imports` (shared `WORKSPACE_IMPORTS_SCHEMA` text in `GLOBAL_SCHEMA` and the
  migration), `imported_from` on `architect`/`builders`, `codev-types` `SourceTower` /
  `ImportedFrom` / `WorkspaceCopyOf` / `formatCopyLabel`, and the accessors in `state.ts`.
- `setArchitect` and `setArchitectByName` now share one `ON CONFLICT DO UPDATE` writer that
  overwrites every column they own (pid/port reset to 0 as before), so `imported_from` survives.
- JSON columns are read strictly (exact keys, types) and a bad value fails the read naming the
  column and row. Codev is the only writer, so a bad value means corruption, not input.
- `workspace_imports` is keyed by `workspaceKey()`, like `known_workspaces` (the registry it sits
  beside), not by `normalizeWorkspacePath()` as `architect` is. On POSIX the import path is
  already real-pathed (X3), so the two agree for every imported workspace.
- The purge removes the import record; `PurgeCounts.importRecords` is optional (an older Tower
  has none), and `afx workspace remove` prints it only when non-zero. Phase 8's remove-a-copy test
  covers that printed line.
- The worktree had no `node_modules`; ran `pnpm install --frozen-lockfile`.
