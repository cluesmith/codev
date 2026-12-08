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

## Implement — Phase 2 `archive_format` (2026-12-08)

- Context refreshed at the plan-phase boundary; resumed from `.builder-state.md`.
- Dependency: **`tar-stream@^3.3.0`** in `packages/codev` (3.3.0 published 2026-11-23, the newest
  3.x at least two weeks old). It ships its own types, so no local `.d.ts`. It pulls `streamx`,
  `b4a`, `fast-fifo` and `bare-*` packages (Bare-runtime shims, unused on Node). Used only as a
  header codec: Codev reads every source file and writes every extracted file itself.
- Library in `agent-farm/lib/workspace-archive/`: `manifest.ts` (type, `parseManifest`),
  `entries.ts` (new, not in the plan's file list: the per-entry rules, `ArchiveRefusal` and the
  part checksum, shared by the writer and both reader passes so they cannot drift), `writer.ts`,
  `reader.ts`, `exclusions.ts`, `jsonl.ts`.
- Format decisions a later phase relies on:
  - Part checksum = sha256 of `JSON.stringify([[name, type, size, sha256], …])` in archive order;
    a folder's sha256 is of nothing, a symlink's is of its target. `uncompressedBytes` = every
    entry's size except `manifest.json`'s (`rows.json` counts).
  - No root entries: names are `workspace/<rel>` and `conversations/claude/<folder>/…`.
  - Conversations carry files and folders only; the writer refuses a symlink there, so Phase 3's
    selection must skip symlinks inside `~/.claude/projects/<folder>`.
  - Modes travel as `& 0o777` (no set-id or sticky bits); uid/gid 0 and no user names in headers.
  - Names over 100 bytes, or non-ASCII, get pax headers.
- `extractPart(part, destRoot, { claimed })`: writes only into folders it creates or that the
  caller claimed (Phase 6 passes the conversation folders it claimed by exclusive mkdir). A folder
  that already exists, even when the archive only implies it as a parent, is a refusal (the #1145
  class). Returns `archiveSha256`, and refuses if the file's bytes differ from validation's even
  when every entry matches.
- Validation reports a manifest of another format or format version ahead of any entry problem,
  so a future layout gets the "made by Codev X" message rather than "outside the roots".
- Small source files (≤ 8 MiB) are read whole and travel as read, so a file rewritten in place
  during export still makes a consistent archive. A larger file that shrinks while streaming
  fails the writer (`FileShrankError`, naming the file); the export then aborts and re-runs.
- Found while testing: Node's `createReadStream`/`createWriteStream` close a caller's fd on
  `destroy()` even with `autoClose: false`. Both passes and the writer use small fd-owned streams
  instead, which never close the descriptor.
- Tests: `spec-2104-archive.test.ts` (round trip, `tar -tzf`, every crafted refusal, extraction
  re-validation, written-bytes checksums, jsonl, 0600/no-overwrite, entry-rule table, writer
  misuse) and `spec-2104-exclusions.test.ts`. 110 tests. The archive file skips on Windows
  (export and import refuse there).

## Implement — Phase 3 `export_selection` (2026-12-08)

- Context refreshed at the plan-phase boundary; resumed from `.builder-state.md`.
- Delivered, each tested on its own (`__tests__/spec-2104-export-selection.test.ts`, 54 tests):
  - `lib/workspace-export/rows.ts`: `readExportRows(db, ws, { carriedSessions, harnessOf? })`,
    `EXPORT_COLUMNS`, `harnessFromCommand`, `NotKnownWorkspaceError`. Refuses a writable handle.
  - `lib/workspace-export/walk.ts`: `walkWorkspace(root, { includeEnv, exclude, outputPath })`,
    `ExcludePatternError`, `WalkGitError`.
  - `lib/workspace-export/conversations.ts`: `selectConversations(projectsRoot, ws, knownPaths)`,
    `knownConversationPaths(ws, builderWorktrees)`, `readTranscriptCwd`.
  - `lib/claude-trust.ts`: `readTrustFlags(home, paths)` → `{ flags, noEntry, reason }`.
  - `lib/cloud-config.ts`: `readSourceIdentity(stateDir)` → `{ towerId, towerSlug } | null`.
- Decisions a later phase relies on:
  - **`EXPORT_COLUMNS` is the one column list**: Phase 5's row validation must read it.
    `architect` carries `id, session_id, cmd, started_at` (the spec's list; import sets the
    path from the manifest). `builders` carries every column except `pid, port, terminal_id`
    and `imported_from`, which Row validation says import derives from the manifest.
    `cron_tasks` carries `task_name, enabled`.
  - Architect harness: `harnessFromCommand(cmd)`. A command it does not recognise is Claude
    Code (as `resolveHarness` defaults); a retired name has no session capability, so its row
    is kept and starts fresh, as Tower keeps it. Phase 4 may pass a config-aware `harnessOf`.
  - A folder's other content (`memory/`) travels only when the folder holds at least one
    transcript and every transcript in it, a link named like one included, travels for that
    folder's own known path. A folder with no transcript keeps its `memory/` behind: with
    no transcript nothing shows whose folder it is (the `/x/a.b` vs `/x/a-b` collision).
  - The walk trusts `git check-ignore` for dependency folders, asked once per round per
    repository (any folder holding a `.git` entry). Measured: git never reports a folder
    holding a tracked file as ignored, so a tracked `build/` is kept, including inside a
    worktree under a main checkout that ignores `.builders/`. Nothing inside `.git` is asked.
    A git failure stops the walk (`WalkGitError`) instead of guessing.
  - Credential and `.env*` rules apply to regular files; a link travels as a link (it carries
    a path, never content). An unreadable folder in the walk throws; one inside an excluded
    folder makes its byte total `partial`.
  - `--exclude` compiles with `compileIgnoreRule`, extracted from `tree-snapshot.ts`'s
    `readRootIgnore` (one compiler, same subset: no `!`, no `[…]` classes). A `!` or blank
    pattern is an `ExcludePatternError`.
- Fixed in place: Phase 2's `spec-2104-archive.test.ts` used `'/tmp'` as crafted link targets,
  which fails `scripts/tmp-residue-check.mjs` (the CI unit job). Renamed to `'/outside'`.
- First `porch done` failed one test: `peer-storage-migration.test.ts` allows mailbox SQL only in
  `db/mailbox.ts`. The held-mail count is now `countHeld(db, scope)` there; `rows.ts` calls it.

## Implement — Phase 4 `export_command` (2026-12-08)

- Context refreshed at the plan-phase boundary; resumed from `.builder-state.md`.
- 12:36 the architect said the owner is moving his workspaces to cloud machines today by a hand
  runbook, and wants export and import for the top-up at cut-over. Orders: keep the plan's order and
  tests, cut no corners, send run instructions once step 4 is pushed (and again for import), and say
  what in steps 4–6 depends on later steps. Answered: export depends on nothing later. Import works
  on its own, but the cron hold and cutover (step 7), the send refusal (8), the trust offer (9) and
  the first-run screen naming (10) come later.
- Delivered: `commands/workspace-export.ts` (`workspaceExport`, `resolveExportWorkspace`,
  `gitConfigFiles`, `urlCredential`, `gitCredentialRefusals`, `defaultArchiveName`,
  `ExportRefusedError`) and `afx workspace export` in `cli.ts`. Tests:
  `__tests__/spec-2104-export.test.ts` (49 tests).
- Order inside export: Windows and other platforms → read-only `global.db` (missing or older schema
  is an error naming the fix) → resolve → one row read → refusals that walk nothing (protected
  directories, copy) → link, folder-exists and repository-top refusals, plus the known paths →
  walk → git-config credential refusal → conversations → write. A protected workspace (home, say)
  is never walked.
- Decisions:
  - **Git credentials are checked in the config files that would travel**, not only the
    workspace's: `.git/config`, `config.worktree`, each `worktrees/*/config.worktree`, each
    submodule git folder's `config` (`modules/**` folders holding `HEAD`), and nested
    repositories' `.git/config`. Read by `git config --file F --includes --null --list` (rather
    than `--get-regexp`, whose exit 1 for "none" the runner cannot tell from a failure). Every key
    and value is checked for a URL with userinfo. A password always counts. Over http(s), a user
    part shaped like a token counts: a known prefix (`ghp_`, `github_pat_`, `glpat-`, …) or 20+
    characters mixing letters and digits. An ssh user (`git@`) never counts. Also refused: an
    `Authorization` `http.*extraheader`, and a config git cannot parse (it could not be checked).
    Refusals print the URL with its userinfo stripped and never the secret.
  - **Transcripts are capped at the length their cwd was checked at** (`ConversationEntry.
    checkedBytes` → writer `AddFileOptions.maxBytes`). Otherwise lines appended between selection
    and write, never cwd-checked, would travel.
  - **A workspace file that vanishes between walk and write is skipped and named** (`.git/*.lock`
    churn on a running workspace). A vanished transcript fails the export instead, since rows and
    manifest already count it. Any failure aborts the writer, which removes the partial file.
  - **Fixed in place (Phase 3 `rows.ts`)**: split into `readRawExportRows` and
    `classifyExportRows`, so the command reads the rows once (`readExportRows` composes the two).
    And a builder whose `spawned_by_architect` names an architect that does not travel (a C8
    left-out sibling, or one already gone) is written with NULL and named in the output. Row
    validation (Containment) would otherwise refuse the whole archive at import; Tower routes
    NULL to main, its existing fallback when the spawning architect is gone.
- Open, for Phase 5 / the architect: a builder row whose worktree lies **outside** the workspace
  would make import refuse the archive (Containment). X3 does not list it as an export refusal, so
  export does not refuse it. Codev's worktrees are always under `.builders/`.
- Not changed, worth knowing: by default the archive is written to the current directory. When
  that is inside the workspace, a later export carries the earlier archive, as the spec allows
  (only the output file itself is excluded).
