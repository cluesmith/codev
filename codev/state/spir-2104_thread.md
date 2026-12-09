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

## Implement — Phase 5 `import_route` (2026-12-08)

- 19:12 architect (binding): the owner ruled 'Site Manager' → 'Machine Manager' and 'site' (the
  machine) → 'machine' everywhere (#2126, builder air-2126 doing it as one PR). For this branch:
  do NOT rename anything now; when the architect says #2126 merged, merge main and apply the same
  map to everything this branch added; in new prose (specs, docs, messages to people) say
  'Machine Manager' and 'machine' from now on.
- 19:12 architect: #2126's rename needs a migration and takes v25, so this branch's migration moves
  to **v26** at merge (renumber: migrations.ts block + `GLOBAL_CURRENT_VERSION`, the
  spec-2104-migration test, the version pins, the peer-storage-migration log-line list). Not now:
  when the architect says #2126 merged.
- Delivered:
  - `packages/types/src/workspace-import.ts` (exported from the index): `IMPORT_RECORDS_ROUTE`,
    `CUTOVER_ROUTE`, `IMPORT_RECORDS_MAX_BODY_BYTES` (72 MiB: rows.json may be 64 MiB), the row
    types `WorkspaceRows` & co. (rows.ts's `ExportRows` types are now aliases of these: one
    definition), `RowRefusal`/`RowRule`, `ImportRecordsRequest`, `AnswerTrustRequest`,
    `ImportRefusal{code,item,message}`, `ImportRecordsResponse`, `CutoverRequest/Response`
    (Phase 7 may refine), `HeldStart` (Phase 11). `formatSourceTower` added to workspace-copy.ts;
    `formatCopyLabel` uses it, as does the first message.
  - `lib/workspace-import/validate.ts`: `validateRows(rows, workspacePath, carried|null)` (every
    refusal at once, then C8 → `{rows, adjustments, startsFresh}`), `workspacePathRefusal` (I3),
    `sourceRefusal` (source fields printable ≤255 chars, `exportedAt` exactly as toISOString
    writes it: these go into a PTY message), `validateTrustList`, `knownPathsInArchive`,
    `carriedWorkspaceSessions`, `transcriptSessionId`, `COLUMN_TYPES`, `BUILDER_STATUSES/TYPES`.
  - `lib/workspace-import/first-message.ts`: `firstMessageText`, `IMPORT_SENDER = 'af-import'`.
  - `servers/workspace-import.ts`: `answerImportRecords(body, deps)`, `handleImportRecords`,
    `towerWorkspaceImportDeps`; registered in tower-routes.ts beside the purge route.
- Decisions a later phase relies on:
  - **The route never trusts the CLI.** Dry run: rows + I4 (five tables, address name). Real
    run, against the files in place: conversation folders must sit directly under
    `<home>/.claude/projects`, be real folders (not links), be listed once and be named
    `encode(known path)` or `encode(ws)-…` (C7 deletes exactly these); carried architect
    sessions are read from disk in `encode(ws)`, and only when that folder is in the list;
    any C8 change the route's own validation would make means rows and files disagree →
    `SESSION_NOT_CARRIED`. So **Phase 6 must post rows already C8-adjusted** (its own
    `validateRows` with `carriedWorkspaceSessions` from the archive), and post the real request
    only after extraction.
  - One `.immediate()` transaction re-runs the I4 checks first, then inserts with explicit SQL
    (runtime columns 0/0/NULL, `imported_from`, cron id `getTaskId(ws, name)`, last_* NULL,
    `last_launched_at` now), the import record (trust offer NULL when empty) and one held
    mailbox row per architect via `enqueue` (reason `no-live-pty`, from `af-import`). A key or
    address-name index conflict inside it maps to `ROW_EXISTS`/`NAME_TAKEN`; any other throw →
    500 `WRITE_FAILED` ("wrote nothing", true: rolled back). The overview broadcast after commit
    is guarded so it cannot turn a written import into a reported failure.
  - Statuses: 200 ok; 409 when every refusal is ROW_EXISTS/NAME_TAKEN; else 400; 404 for a
    trust answer with no import record. The CLI reads refusals from `errorBody`.
  - Builder ids: by the address grammar (parses alone back to itself; not manager/architect/arch;
    no edge spaces or control chars) — `task-Ab_3` (mixed-case short ids) is valid. Architect ids:
    `main` or `validateArchitectName`. `enabled` must be 1 or 0.
  - Trust offer known paths = the Conversations definition (workspace, each builder row's
    worktree, each `.builders/<x>` holding `.git`), which is exactly what export recorded trust
    for; the F2 parenthetical lists only the last kind, and a builder row whose worktree folder
    is gone would otherwise refuse the whole import.
  - A spawning architect is looked up among every architect row that names itself, so a row
    refused for another column does not cascade a `reference` refusal onto its builders.
  - Open item decided: a builder row whose worktree lies outside the workspace makes import
    refuse (spec Containment); export still writes it (X3 does not list it). Codev's worktrees
    are always under `.builders/`, so this only meets hand-made rows. Told the architect.
- Fixed in place: `parseJsonBody` decoded each chunk on its own, so a multi-byte character split
  across chunks became U+FFFD (any route; import bodies are large enough to hit it). It now
  decodes once. Test in `server-utils.test.ts`.
- Refactor: `printable` moved from `lib/worktree-hold.ts` to the leaf `lib/unprintable.ts`
  (worktree-hold re-exports it), so the validators don't pull git/scaffold modules into the CLI.
- Deviation from the plan's test layout: the route's logic is tested through
  `answerImportRecords` with a scratch database, home and workspace, as Spec 2041's purge route
  is (`spec-2104-import-route.test.ts`, 34 tests); the HTTP wiring on a real scratch Tower
  (`startTower`, own state dir, HOME) is `spec-2104-import-route.e2e.test.ts` (2 tests: dry run,
  import over 1 MiB, second import refused ×5, trust answer, 401 without the key) — unit tests
  never start a Tower here. Validators: `spec-2104-import-validate.test.ts` (46).
- First `porch done` failed 30 tests, all in `canvas-relay.test.ts`: its mock request is
  `Readable.from([text])`, which yields strings, and `Buffer.concat` refuses them. Production
  requests yield Buffers. `parseJsonBody` now takes a text chunk as its UTF-8 bytes; tested.
- Second `porch done` passed (build, full unit suite green); porch committed the phase.

## Implement — Phase 6 `import_command` (2026-12-08)

- Context refreshed at the plan-phase boundary; resumed from `.builder-state.md`.
- 19:36 architect: import refusing a builder row whose worktree lies outside the workspace is
  right; export should say so at the source, as a warning in its summary (not a failure), with one
  test. No `--json` for export (the spec has none). Done first: the Containment rule now lives in
  the leaf `lib/workspace-import/containment.ts` (`worktreeInsideWorkspace`, `isPlainPosixPath`),
  which import's `validateRows` and export's `classifyExportRows` both call (a new
  `outsideWorktrees` list); export prints one `Warning: builder <id>'s worktree <path> does not lie
  under the workspace, so import will refuse this row, and with it the whole archive.` per row and
  still writes the archive. Test in `spec-2104-export.test.ts` (also checks `validateRows` refuses
  the exported rows for `containment`).
- Delivered: `commands/workspace-import.ts` (`workspaceImport`, `towerImportCall`,
  `ImportRefusedError`, `ImportFailedError`, `TowerNoAnswerError`) and `afx workspace import
  <archive> [--dry-run] [-p <port>]` in `cli.ts`; `lib/claude-first-run.ts`
  (`predictFirstRunScreens`); `signInCommand` in `codev-lib/harness-checks.ts` (Phase 11 can use
  it); `installedClaudeVersion` in `codev-lib/claude-cli.ts`, now shared by export and import.
  Tests: `spec-2104-import.test.ts` (36), `spec-2104-import.e2e.test.ts` (2, scratch Tower).
- Order: Windows → Tower running → open + validate once → rows (C8 applied here, so Tower gets
  rows that agree with the conversations), source, trust list, conversation folder names → this
  machine (path, conversation folders, parents creatable, free space) → Tower dry run → (stop if
  `--dry-run`) → parents, claim path, extract workspace, claim folders, extract conversations →
  post rows with the extraction pass's hash and the trust offer pending.
- Decisions:
  - **The route runs for real in the unit tests**: the command's `tower` seam is
    `answerImportRecords` over a scratch database and the same scratch home the command writes,
    so every refusal and row is the route's own. The e2e adds the HTTP hop on a scratch Tower
    (whose local key is the test process's own, so the in-process client authenticates).
  - **A lost answer is settled by asking, never by guessing.** If the real post gets no answer
    and the request may have arrived (a timeout or reset, not a refused connection), import asks
    again with a dry run: rows for the path mean they were written (import claimed the path, and
    the first dry run found none), so the files stay and it reports success; none means nothing
    was written, so the files go; no answer at all means nothing is removed, and it says how to
    tell (`afx workspace list`). Removing files under written rows would be worse than debris.
  - **The folder-name rule is one function** (`conversationFolderNameRefusal` in validate.ts):
    the CLI checks the archive's folders before writing, the route checks the folders in place.
    Also refused before writing: a conversation entry directly under `conversations/claude/`,
    outside any folder (it would land in `~/.claude/projects` itself, unclaimed).
  - Free space: the computed total is checked against each destination's filesystem (the
    workspace's nearest existing ancestor, and `~/.claude/projects`'s when conversations travel).
  - First-run prediction refines the plan's rule with keys verified on a real machine:
    onboarding when `.claude.json` is missing **or** lacks `hasCompletedOnboarding: true`; the
    bypass warning is accepted by `skipDangerousModePermissionPrompt: true` in
    `~/.claude/settings.json`; it checks the configured architect and builder commands and the
    imported architect rows' commands. A file it cannot read is printed as "could not tell".
  - Everything archive-derived is printed through `printable` (refusals, output lines): entry
    names and manifest text are anyone's, and an escape sequence could rewrite the terminal.
  - The ws path refusal for a Windows path comes from the manifest parser (Phase 2) before
    anything else, so the I3 Windows case is that refusal.
- Not done here (later phases): the trust offer itself (Phase 9; the output says it is kept for
  `afx workspace start`); the cron hold and `afx workspace cutover` (Phase 7: the output already
  names cutover, as I7 requires); sign-in gating of starts (Phase 11).
- For the architect: import writes a workspace at whatever absolute path the manifest names, so
  a hand-crafted archive could create a new folder in, say, `~/.config/systemd/user` if it does
  not exist yet. The spec's I3 does not refuse such paths (export refuses protected directories,
  X3). Not changed; raising it.
- Test refactor: Phase 2's `craft()` moved to `__tests__/helpers/workspace-archive-craft.ts`
  (`craftArchive`), shared by the archive and import tests.

## I3a: import refuses protected paths (architect's addition, 2026-12-08 20:05)

- The architect answered the question above: add the rule. Prescribed: import refuses a manifest
  path export's X3 would refuse (same helper, one list), and any path inside a dot-folder of the
  home directory or inside Tower's state directory; real path of the deepest existing ancestor;
  refuse before anything is written, naming the path and the rule; `--dry-run` reports it; tests
  per case; spec rule I3a; listed in the PR as an addition the architect asked for.
- Built: `lib/workspace-import/protected-paths.ts` holds X3's list (`protectedDirectories`),
  `protectedMatches` (is/holds, which export's refusal now uses) and `importPathRefusals` (I3a),
  called in `planImport` before the "already exists" check, so dry run and real run share it.
- Decisions inside the prescription:
  - A path that *is* a dot-folder of home (`~/.newtool`) counts as inside it: its contents
    would be written there. A dot-folder that does not exist yet counts too.
  - Paths are compared as written and by real path. The real path uses `realpathSync.native`,
    which on macOS returns the on-disk case (the JS realpath keeps the typed case, and POSIX keys
    are case-sensitive, so `/users/MWK/.ssh/x` would otherwise pass).
  - A home dot-folder that is a symbolic link (dotfiles setups: `~/.config` → `~/dotfiles/config`)
    counts at its target too; otherwise a path under the target dodges the rule.
  - A path that cannot be resolved, or a home that cannot be listed, is a refusal ("could not be
    checked"), never a pass. Export gets the same: its old helper fell back to the path as
    written on any realpath error; now that is a refusal too (new export test).
- Tests: 12 in spec-2104-import.test.ts (`I3a`), each also confirmed failing with the rule
  switched off; 1 new export test. Tower's route is unchanged: it writes rows, not files.
- Follow-up (architect, 20:13): the ~/Library gap is closed. The shared list gains `~/Library`
  on macOS and `~/AppData` on Windows; each entry carries `refuseInside`, and import refuses a
  path inside such an entry (the state directory, ~/Library, ~/AppData). Export's X3 is still
  "is or holds". The AppData entry is dormant today: export and import both refuse on Windows
  at once, so it is tested at the list level with the platform forced to win32. Each new test
  was confirmed to fail with the entries removed.

## A trial on a scratch target: the architect's fixes and rulings (2026-12-08 20:14-20:21)

The trial worked end to end (archive, dry run, folder and records, git state equal to the source,
first-run screens predicted). The architect asked for two fixes (A1, A2), confirmations (B1, B2),
estimates (C3-C6), then ruled: C3 and C4 to be built here, C5 to a follow-up issue, C6 stays
with #2106 (no --replace), and B2's manifest to record why the trust list is empty. Each is an
addition the architect asked for, to be listed in the PR.

- A1 (built): a `.env*` symbolic link travels as a link either way (it holds a path, not a
  secret); the walk records each with what its target does (carried, left out, outside the
  workspace, missing), judged by real path, and export's summary names it, saying when it will
  dangle on the new machine and that `--include-env` carries an env file it points to. A
  builder folder's regular `.env` was already covered by `--include-env` (the name rule applies
  at any depth). Chosen over leaving the link out: once the person puts the workspace's `.env`
  in place by hand, the builder folders' links work again with no further step.
- A2 (built): import names the Tower it writes to, in the dry run and before writing:
  `Tower: port N, <where the port came from>; its state directory is D`. The port's wording is
  `describeTowerPort` (--port, CODEV_TOWER_PORT, or the default). The state directory is
  Tower's own answer, not the CLI's environment: every dry-run answer of the import route now
  carries `tower: { stateDir }` (the folder of the global.db it writes), refused ones included,
  so a Tower started with other state is named truthfully. An accepted dry-run answer without it
  means Tower runs another Codev, and import stops. No new prompt.
- C3 (ruled: do it; built): a transcript travels when every cwd it names is a known path or lies
  under the workspace path; no cwd, a malformed record, or any cwd outside still fails closed.
  `mixed-cwd` is gone as a reason. A carried session is counted under its folder's known path
  when it names it, else under the first cwd it names (resume finds sessions by folder and id,
  so the folder's path is the right home). Memory travels when its folder is a known path's and
  every transcript in it travels, with at least one (an empty folder shows nothing about whose
  it is: the existing test for that stays). Export's summary gains
  `Transcripts: N travel, M stay (<reasons>).` Spec steps 3-4 corrected, with the counts as the
  why. The finding behind it: on one machine, 9 of 14 of a workspace's transcripts and 164 of
  192 of its builders' named several cwds, all inside the workspace.
- C4 (ruled: do it; built): export reads global.db back to schema v17 (Codev 3.3.0), read-only
  and never migrated. Column-by-column check against migrations v17-v25: every column read is
  present at v17 and unchanged since, except `known_workspaces.address_name` (v20: absent means
  null) and `workspace_imports` (v25: absent means not a copy); v22's mailbox rebuild and v21's
  held-for-release rows leave the held count's meaning for a workspace unchanged. The columns
  are also checked at runtime (`readExportSchema`): one missing stops export, naming it. Below
  v17 export refuses, naming the version. Fixtures: the fresh-install schemas of 3.3.0 (v17),
  3.3.3 (v18), 3.3.8 (v19) and 4.0.0 (v24), generated from each tag's GLOBAL_SCHEMA and kept as
  SQL text beside the existing v20 fixture. Tests prove the database file's bytes and its folder
  listing are unchanged and `_migrations` still says the old version.
- B2 (asked if cheap; built): the manifest gains `trustNotRead` (why the source's
  `.claude.json` was not read, or null when it was); the parser refuses a reason beside trust
  entries. Import says which applies when nothing travelled: not read (with the reason) or read
  with none trusted. The ENOENT reason is now worded for either machine ("Claude Code had not
  run under that home"), since it travels.
- C5 (streaming): not in this project; a follow-up issue. C6 (top-up): stays with #2106, no
  --replace.

## Phase 7: copy labels, cron hold, cutover (2026-12-08)

- C1 labels: one wording, `formatCopyNotice` (codev-types): `copy of <tower> · not cut over
  (exported <time>)`. Tower adds `copyOf` to the address book (`afx workspace list`, text and
  --json), `GET /api/workspaces`, DashboardState, `GET /api/workspaces/:path/status` (`afx
  status`) and the activation answer (`afx workspace start`). Every one reads `workspaceCopyOf`.
  The CLI surfaces take `copyOf` from Tower's answers rather than reading global.db themselves:
  Tower answers for the caller elsewhere, and eight status test files mock the state module.
  The dashboard shows it beside the title on desktop and as a banner above the tabs on a phone
  (the mobile layout has no header).
- C2 cron hold: `CronDeps.isCopy` (required; production `workspaceCopyOf(ws) !== null`).
  `cronHold(ws)` is the one answer for tick, @startup and the listings (`held` in
  `/api/cron/tasks` and task status; `afx cron list` STATE column, `afx cron status` Held). A
  workspace whose copy state cannot be read is held, and the reason says so (rule: a failed
  read is never "not a copy"). A manual `afx cron run` is unchanged, per the plan.
- C6 cutover: `POST /api/workspaces/cutover`. One immediate transaction: refuse no record
  (404 NOT_A_COPY) or already cut over (409 ALREADY_CUT_OVER); set `cutover_at`; queue one
  local held message per architect from `af-cutover` (reason null; the drainer's backstop
  delivers it at the next clear prompt). `afx workspace cutover [workspace] [--yes] [-p]`
  resolves the workspace from Tower's address book (path, name as `afx workspace list` prints
  it, or the one holding cwd). It refuses on Windows, refuses a non-copy, asks the spec's
  question on a terminal (default No), needs --yes off one, and prints the `afx workspace stop`
  command for the original. Nothing goes to another Tower; the test stubs the peer sender and
  fetch, and asserts neither is called.
- The CLI cannot tell "never imported" from "already cut over" before asking (copyOf is null
  for both), so its pre-check names both. Tower's route tells them apart and guards the race.

## Addition after Phase 7: tunnel refusal on cutover and import (2026-12-08)

At the architect's request: `POST /api/workspaces/cutover` and `POST /api/workspaces/import-records`
refuse a request that came through Codev Cloud's tunnel, with `NOT_OVER_TUNNEL` (403). Cutover is
the person's act at the machine; import writes rows the local command just checked against local
files. There is now one check, `isOverTunnel(req)` in `lib/tunnel-client.ts` beside the header,
with one message, `notOverTunnelMessage(act)`. Peer-routes' private copy is gone; inbox release
and shutdown use the shared check too. The IDE cookie route's `=== '1'` check is left as it was:
a different subsystem with its own refusal body. The import route refuses every body over the
tunnel, the trust answer included. Both tests fail with the check turned off. The spec gets one
line under C6.

## Phase 8 copy_edges: send refusal, resume warning, removing a copy (2026-12-08)

- One question, one function: `importedBuilderOfCopy(ws, id)` in state.ts ("its row has
  imported_from and its workspace is not cut over"). Both the send refusal and the resume
  warning read it. Texts in `lib/workspace-import/builder-notices.ts`.
- C5: Tower answers `409 STOPPED_IMPORTED` with the spec's text. Deviation from the plan, toward
  the spec: the plan named only the NOT_FOUND → registry branch, but the spec says "no live
  terminal", so the dead-session branch (routing entry, PTY gone) refuses too. The
  not-writable branch (process alive, connection down) still holds. The resume command in the
  text is `afx spawn <issue> --resume`: spawn takes the issue, not the builder id, and
  task/protocol/worktree builders cannot be resumed by spawn at all (fresh random ids).
  `send.ts` needed no change: it already prints Tower's message and exits 1; the CLI test pins it.
- C4: `warnIfResumingImportedBuilder` runs at the two resume sites that can resume (spec and
  issue-driven), after the worktree check and before the conversation lookup. The test drives
  the real `spawn()` and checks the warning comes before "(resuming conversation)".
- C7: Tower's dry-run check carries `importRecord {copy, conversationFolders}`. The command
  lists the folders (a copy's as deleted, a cut-over one's as kept), and for a copy deletes them
  after the tree and before the purge, with the tree's link-safe deletion. A failure keeps the
  records, so a second run finds them again (tested). Added guard: each recorded folder must sit
  directly under this home's conversation root, or removal refuses and deletes nothing.
  `conversationsRoot(homeDir)` replaces three hand-built `~/.claude/projects` paths
  (export, import command, import route).
- Negative checks: each new test fails with its code turned off (both send branches, the
  warning, Tower's import record, the guard).

## Trial additions after Phase 8 (architect, 2026-12-08 21:19)

A second trial on a scratch target passed; three changes from it, each at the architect's request:
1. A `.env*` file git tracks travels without `--include-env` (walk.ts: env candidates are
   emitted in place, then dropped unless tracked or `--include-env`; the tracked check is the
   one credential files already used, now shared as `trackedAmong`). Credential files git
   tracks are still left out, as the spec's "always" says; raised with the architect. Test:
   after import, git status is clean where the source's was.
2. `@startup` at cutover: `runStartupTasksAtCutover(ws)` in tower-cron starts each enabled
   `@startup` task once, in the background, in order, and names them. The cutover answer
   carries `startup: {started: [...]} | {notStarted: why}`; the command prints the count. A
   failure is reported, never thrown, since the cutover is already recorded. Tests: with no
   restart while held, and with two restarts while held, each task runs exactly once.
3. The cutover output says when scheduled tasks first run (next matching minute; Tower checks
   once a minute on a cycle counted from its start).
4. Ruled 21:32: credential-named files git tracks travel too. One rule: what git tracks
   travels; the deny-list applies to untracked files only (still "always" there). The archive
   carries `.git`, so a tracked file's content is in it anyway; leaving out the working copy
   protected nothing and dirtied the copy's git status. walk.ts emits a credential file in place
   and drops it afterwards unless tracked; export names each tracked one ("Included credential
   file: … it travels because git tracks it") and the manifest's `excluded.credentialFiles` lists
   only the untracked. Spec corrected (overview, X2, X8, brief item 1, Archive contents, table).
   The approved plan still describes the old rule; left as written. Test: a committed server.key
   arrives and git status is clean; an untracked server.key stays behind.

## Phase 9 trust_offer (2026-12-08)

The F2 offer, at import and deferred to `afx workspace start`, in the CLI only.
- `lib/claude-trust.ts`: one loader of `<home>/.claude.json` now serves the reader (export) and
  the new writer. `writeTrustFlags` sets only `hasTrustDialogAccepted` where absent or false,
  writes a temp file beside the file's real target (a linked dotfile stays a link) with its
  mode, re-reads the target and renames only if it is unchanged (else starts over, 3 attempts,
  then refuses), reads back and reports what did not hold. `trustOfferListing` reads `.mcp.json`
  server names and hook events/commands from both settings files at the time of asking; a file
  it cannot read, or in a shape it does not read, says "look at the file before you answer",
  never "none". `runTrustOffer` lists, asks (default No), writes on yes, then records.
- Decision: the offer is asked only when a yes can be written: a terminal, and a
  `.claude.json` that exists and reads as Claude Code's state. The spec defers on "no terminal"
  and "no file yet"; a malformed file is deferred the same way (not asked, said, kept) instead of
  asking a question whose yes would be refused. A file that turns malformed between the question
  and the write is refused and said, and the answer counts (spec: any answer, once).
- The answer is recorded after the write, so a lost record means a harmless re-offer (the write
  is idempotent), said in the output.
- Tower's activation answer carries `pendingTrustOffer` (state.ts `pendingTrustOffer`, one
  answer: unanswered offer, independent of cutover); only `start.ts` acts on it. A test checks no
  `servers/` module imports the offer, the writer or the terminal question.
- At import the offer comes before the first-run prediction, so a yes leaves no folder-trust
  line. `askOnTerminal`/`isInteractiveTerminal` moved to `lib/terminal-question.ts`, shared
  with cutover.
- Tests: `spec-2104-trust.test.ts` (writer, listing, prompt; import and start on node-pty and
  off a terminal via a driver running the real commands over a scratch home and database file);
  activation answer in tower-routes.test.ts.
- Not shown in the listing: other commands a project settings file can name (`statusLine`,
  `apiKeyHelper`) and enabled plugins, which trusting may also let run (unverified). The spec
  names MCP servers and hooks only; raised in the review as a possible follow-up.

## Phase 10 first_run_screens (2026-12-08)

- `servers/first-run-screens.ts`: `recognizeFirstRunScreen(harness, screenText)` names Claude
  Code's folder-trust question, onboarding (theme), bypass-permissions warning and sign-in screen.
  Positive identification only: more than one of the screen's own lines, each matched whole, and
  the screen's last non-empty line must be the dialog's (so a transcript quoting the question, with
  a composer below it, is never named). Codex, agy and OpenCode: never named.
- The words live once, in the sdk (`hold-verdict.ts`: `FIRST_RUN_SCREENS`, `firstRunScreenWords`,
  `firstRunWords`, `firstRunGateDetail`); CLI, server and page import them. `formatVerdict` renders
  a first-run detail as its words. New `MailboxGateDetail` values `first-run:folder-trust`,
  `first-run:onboarding`, `first-run:bypass-permissions-warning`, `sign-in` (outside
  `isUnverifiableVerdict`, so they never escalate).
- The render gate runs the recognizer on any not-clean Claude Code verdict (never on a clean one,
  so naming a screen can never turn a hold into a delivery).
- Site Manager: the readiness reading carries the screen; a named screen is not ready AT ONCE
  (#2047 "at once"; architect confirmed 22:20), its reason the words plus `afx manager attach` /
  its pane. `SiteManagerState.firstRunScreen` (new, optional) lets the page word it. Unrecognized
  screens keep the 45 s grace and today's reason.
- `afx status`: the held summary carries each agent's newest gate detail (`latestDetail`); the
  overview's new `heldDetails` map feeds a `↳ <words>` line under an architect or builder, and
  `waiting` in `--json`. Held-mail notices (owner, Site Manager senders) and `afx inbox show` word
  the screens; the old "REPAINTED" self-clearing text no longer applies to them.
- Fixtures, at the architect's direction (22:20): all four screens are LIVE recordings of Claude
  Code 2.1.340, run signed out under `env -i` with HOME and CLAUDE_CONFIG_DIR scratch, autoupdate
  and telemetry off, on a node-pty that was sent no key, at 110x32 and 80x24; scratch homes removed.
  The trust path was replaced with a neutral one. Sign-in is the screen `/login` draws (a launch
  argument, not typed): a signed-out 2.1.340 past onboarding goes straight to its composer, and
  onboarding's own sign-in step needs a key on the theme screen. The bypass warning shows before
  any sign-in. The capture found a real gap: the live sign-in screen ends in `Esc to cancel`,
  which the recognizer written from published text did not allow (a mutation check confirms the
  written fixture hid it). Only written fixture: the quoted-transcript negative (`.written.`).
- Playwright `e2e/spec-2104-first-run-pane.test.ts` (off Tower, port 14103): the header at 360 px
  shows the whole instruction; 1/1 passed; screenshot checked by eye.
- Known limit, for the review: below about 70 columns a real Claude Code wraps its question
  line, and the screen reads unrecognized (the safe direction), not misnamed.
- Environment note: `apps/web` Terminal.* tests fail on this machine's Node 25 (`localStorage`
  undefined without `--localstorage-file`); unrelated to this change, not in porch's check.

## Phase 11: sign_in_gate (#2102, S1–S3) — 2026-12-08

- New `servers/sign-in-gate.ts`: `SignInGate` answers yes / no / unknown from the harness refresher
  (a harness not checked yet is checked first; a failed check, OpenCode, or a harness Codev does
  not check is unknown, which starts as today and logs why). Only `no` holds. Held starts live in
  Tower memory, keyed (`site-manager`, `architects:<ws>`, `architect:<ws>:<name>`); a 30 s
  unref'd interval re-checks each held harness (new `HarnessRefresher.refreshHarness(name)`,
  sharing an in-flight check) and, on the first `yes`, restarts that harness's live agents the
  render gate reads on the sign-in screen, then runs the held starts.
- Restart = SIGKILL to the shellper session (new `servers/sign-in-screens.ts`), never a clean
  exit, so the crash relaunch resumes the conversation (#2066) instead of #1264's fresh restart.
  Only terminals Tower relaunches (`restartOnExit`, shellper-backed) are candidates.
- Held paths: Site Manager start (new state `not-signed-in`, reason = words + command; a stop
  cancels it); `afx workspace start` (held main + persisted siblings, returned as `held`);
  `afx workspace add-architect` (held, no row written; removal cancels it); a crashed architect's
  relaunch (`CrashRelaunch.holdBack` in the session manager; the terminal's 10 s restart wait is
  suspended by `PtySession.holdRelaunch`, so the architect row and session id survive the wait).
  `afx workspace stop` releases a workspace's held starts.
- Surfaces: `afx workspace start` (per architect line + "after a Tower restart, run `afx workspace
  start` again"), `afx status` ("Architects not started:" section; `heldForSignIn` in --json),
  `afx manager status`, `afx site`, `GET /api/site`, the Site Manager pane. Words live once:
  `notSignedInWords()` in harness-checks.
- S3: `afx spawn` runs the builder harness's check before any state; signed out → fatal naming the
  command. Unknown / thrown check → spawns as today.
- Deviations for the review: (1) builders on a sign-in screen are not restarted (their launch
  script relaunches them, Tower does not); (2) only the crash relaunch is gated, not #1264's
  clean-exit fresh restart, nor the Site Manager's own crash relaunch (the plan names its start);
  (3) `HeldStart.signInCommand` is nullable and gained `words`; (4) a held crash relaunch is lost
  with Tower like every held start (spec: memory only).
- Tests: `spec-2104-sign-in-gate.test.ts` (in-process, fake timers, recorded first-run fixtures
  through Tower's own candidate builder) and `spec-2104-sign-in-tower.e2e.test.ts` (scratch Tower,
  stub `claude` signed out then in, built `afx` surfaces, both restart cases).

## Merge of main after the rename (#2126, PR #2130) — 2026-12-08

- Merged origin/main (681fbfcdb) at the clean point after Phase 11's commit 4265f2e2a. 23
  conflicts, all mechanical: the rename against Spec 2104 lines in the same places.
- Database: main's v25 is the rename; this branch's workspace_imports / imported_from step is
  now **v26** (GLOBAL_CURRENT_VERSION 26). Main's version-pinned tests updated to 26; main's v25
  upgrade test walks to GLOBAL_CURRENT_VERSION. The spec's one migration number updated.
- The map applied to everything this branch added: `not-signed-in` lands on
  `MachineManagerStateName`; `MACHINE_MANAGER_KEY = 'machine-manager'` in the sign-in gate;
  `MachineHarness*` types; `afx machine` / `GET /api/machine` in tests; the presence note moved to
  `machine-manager-presence.ts` (main deleted the old file in its rename).
- Kept on purpose: the `site-manager/` home folder path (main keeps it), the v24 fresh-schema
  fixture (a record of v24's shape), a website `certs/site.pem` in an export test, and this
  project's own spec, plan and thread (history, as #2130 kept specs and plans).

## Phase 11 ruling: gate only an identified harness — 2026-12-08

- The architect's ruling on my one open decision (23:36): an agent whose command Codev cannot
  identify (bash, a wrapper) is **not** held, since Tower cannot tell which sign-in it needs, and
  holding a codex wrapper for claude's sign-in would be wrong. Phase 11 had gated such a command
  as claude (Tower's launch default); that is reversed.
- Identified = configured (`shell.architectHarness` / `shell.builderHarness` /
  `shell.machineManagerHarness`, falling back to `architectHarness` for the Machine Manager as
  before) or detected from the command. `identifiedArchitectHarness` / `identifiedBuilderHarness`
  in utils/config.ts; `MachineManagerShell.identifiedHarness`. The launch-side defaults to claude
  are unchanged: only the gate reads the identified one.
- An unidentified agent starts as today, and the gate keeps a note (`noteNotChecked`, memory
  only, cleared with the workspace's stop, the architect's removal or the Machine Manager's stop).
  Words once, in harness-checks: `signInNotCheckedWords(command, setting)` — "sign-in not
  checked: its command `X` names no harness Codev knows, so Tower cannot tell which sign-in it
  needs; set `shell.…Harness` in … to name its harness". Only the command's first word is shown.
- Surfaces: `afx workspace start` and `add-architect` print a line per architect; `afx status`
  has a "Sign-in not checked:" section (`signInNotChecked` in --json, and on the workspace status
  route); the Machine Manager's state carries `signInNotChecked`, shown by `afx manager status`,
  `afx status`, `afx machine` and its pane; `afx spawn` prints the builder's note and spawns. The
  crash relaunch of such an architect relaunches as before. The first-run screen naming (F1)
  covers one that lands on a sign-in screen.
- Tests for each side: unit (crash relaunch bash / wrapper not held, same wrapper with
  `architectHarness` held; Machine Manager on node not held with its note, on a `claude` path
  held; spawn note without a check, same wrapper with `builderHarness` refused; pane note) and the
  scratch-Tower e2e (a second workspace with no setting starts while the named one is held).
  The existing tests now name the stub's harness in settings.

## Phase 12: whole-move E2E, Windows check and docs — 2026-12-08

- `spec-2104-workspace-move.e2e.test.ts` (E1 / E2E-1): two scratch machines, each its own Tower
  (port, state dir, db, sockets), HOME and stub harness, every step through the built `afx`. The
  harness is a new stub (`helpers/workspace-move-stub.mjs`) behind a wrapper named `claude` that each
  machine's `~/.codev/config.json` names as `shell.architect` / `shell.builder`: it records its args
  in that machine's own file and, on `--session-id`, writes a synthetic transcript with a `cwd` (the
  Machine Manager stub's `{"type":"stub"}` line has none, so export would not carry it). Harness
  checks run a signed-in stub claude CLI. Workspace under `~/.agent-farm/test-workspaces/` (the
  existing e2e seam; Linux CI's `/tmp/` prefix rule would hide a tmpdir workspace whatever TMPDIR is).
- A is real, not hand-written rows: `afx workspace start` mints the architect's session, and the
  two builders are started with `afx spawn <issue> --resume` in worktrees made beforehand that hold
  a `.builder-prompt.txt` (so no forge call). Export runs while A runs: `afx workspace stop`
  deletes builder rows, so a stopped workspace would export no builders.
- B: dry run, import, `git status` per worktree equal to the source's, `afx workspace start`
  launches the stub with `--resume <session>` (row unchanged, first message queued from
  `af-import`, `copyOf` listed, `afx cron list` shows `held: copy until cutover`),
  `afx spawn 42 --resume` prints the C4 warning and resumes the carried builder session, a send to
  the stopped spir-43 is refused (`STOPPED_IMPORTED`, no mailbox row), cutover clears the label and
  the hold. 7/7 in ~18 s. A mutation (transcript removed in B before start) fails it on `--resume`.
- Two wording bugs found by reading the real CLI output, fixed in place: import's next steps said
  `afx spawn <id> --resume (builder-spir-42, …)`, but `afx spawn` takes the issue; it now prints
  each builder's own command through `resumeCommandFor(id, issueNumber)`, the function the C5
  refusal uses. Cutover printed "Each of its architect has a message"; now `architectMessagesLine`.
- Docs in both trees: agent-farm.md (a "Moving a workspace" walkthrough, export, import, cutover;
  sign-in and copy notes in workspace start; `copyOf` in workspace list; a copy's conversation
  folders in workspace remove; spawn's sign-in refusal and import warning; send's STOPPED_IMPORTED;
  the cron hold), overview.md, the afx skill (three copies), arch.md (imported workspaces and copy
  state), CHANGELOG. `codev-skeleton/roles/machine-manager.md`'s `afx workspace remove` text is
  still true; left as is.
- E2 (Windows): the refusals are the commands' unit tests; the Windows workflow is dispatched on
  the branch after this commit and linked in the PR.
- The first `porch done` of Phase 12 failed 4 skill-parity tests: the afx skill has a FOURTH copy,
  the repository root's `.codex/skills/afx/SKILL.md`, and the shipped-skill hash history needed
  `pnpm --filter @cluesmith/codev generate-skill-hashes`. Both fixed in a follow-up commit.

## Review phase — 2026-12-09

- Context refreshed at the review boundary; resumed from `.builder-state.md`.
- The Windows run on the branch (48195902646, on 3b239a334) failed 33 unit tests: the 4 skill-parity
  ones already fixed in f5fdd88d7, one pre-existing flake (`peer-pipeline.test.ts` backlog drain,
  also failed on air-2113's Windows run 47988796014), and **29 Spec 2104 tests** the previous
  session had not expected. Causes, fixed in bd2654705:
  - fixtures written for POSIX: raw-SQL row keys not in Tower's canonical Windows form
    (`resolve('/work/copied')`, `realpathSync.native` for the 8.3 name), the 0600 mode check, a
    stub `claude` without a PATHEXT extension;
  - the trust listing joined `.claude\settings.json` on Windows; now always `/`;
  - the cutover suites ran on Windows although cutover refuses there; now skipped there like the
    import suites, the refusals tested with the platform forced;
  - cutover's refusal said "does not run on Windows" against E2's "not supported on Windows". One
    wording now (`notSupportedOnWindows`), also used by Tower's import and cutover routes, which
    now refuse on a Windows Tower instead of calling a Windows path one that "cannot exist on this
    machine".
- Told the architect (late heads-up for a dist rebuild in this worktree, sorry; and the above).
- Review written: `codev/reviews/2104-afx-workspace-export-import-mo.md`. Governance: cold
  arch.md gains "Sign-in gate and first-run screens"; cold lessons-learned gains seven entries.
  No hot-tier change.
