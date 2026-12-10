# Plan: afx workspace export / import — move a workspace, its Tower records and its agents' conversations to another machine

**Specification**: [codev/specs/2104-afx-workspace-export-import-mo.md](../specs/2104-afx-workspace-export-import-mo.md)
(approved 2026-12-08; owner's rulings: trust T4 main-151, cutover L1 main-152, headless connect split to
#2108 main-153).

## Executive Summary

The spec's Approach 1: one archive, one import, and a copy marked until cutover. The work is built
bottom-up so every step stands on what an earlier step delivered, and each step is one commit that
builds and passes the unit suite:

1. **State.** A `global.db` migration adds the `workspace_imports` table and the `imported_from`
   columns, with the accessors every later step reads.
2. **Archive format.** A pure library writes and reads the archive (manifest, entries, checksums,
   extraction safety, the credential deny list), with no CLI or Tower involved.
3. **Export**, in two steps: the selection functions, then the command.
4. **Import**, in two steps: validation with the Tower route, then the command's claims,
   extraction, rollback and output.
5. **Copy behaviour.** Labels, the cron hold and cutover; then the send refusal, the resume warning
   and removal.
6. **The trust offer** (owner's ruling T4), both the immediate offer at import and the deferred
   offer at `afx workspace start`, in one step.
7. **The two machine-setup parts**: #2047 first-run screens, then #2102 sign-in. They are
   independent of the steps above, and ordered so the sign-in gate can use the sign-in screen
   recognizer.
8. **The whole-move end-to-end scenario and docs** last.

**Migration version.** This plan writes the migration as version 24, the next free version today.
Another project (issue #2108, headless connect) and possibly a third (time reporting) may add a
`global.db` migration too. Whichever merges first takes 24, and this project **takes the next free
version at merge time**: it rebases its migration number, `GLOBAL_CURRENT_VERSION` and the migration
test's expectations onto whatever `main` holds when its PR merges.

**Archive library.** The spec rules out shelling out to a system `tar`. This plan adds
**`tar-stream` 3.x** as a direct dependency of `packages/codev`, used as a tar header codec only.
Codev's own reader validates every header and does every write; tar-stream never writes to disk.
Compression is `node:zlib` gzip. `tar-stream@2.2.0` is already in the lockfile transitively; the
direct dependency pins 3.x for `packages/codev` only, at the newest 3.x release at least two weeks
old when Phase 2 starts. If its published types lag the 3.x API, a small local declaration file
covers the parts used.

**Review trial.** This is the third trial project: no per-phase code reviews, and the PR review as
usual. Each phase's tests are its only check until the PR, so every acceptance criterion names its
test, and the two largest pieces (export and import) are split before they start rather than "if
they grow".

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "copy_state_db", "title": "Copy state in global.db"},
    {"id": "archive_format", "title": "Workspace archive format library"},
    {"id": "export_selection", "title": "Export selection: rows, workspace walk, conversations, trust, source"},
    {"id": "export_command", "title": "afx workspace export command"},
    {"id": "import_route", "title": "Import validation and Tower import route"},
    {"id": "import_command", "title": "afx workspace import command"},
    {"id": "copy_labels_cutover", "title": "Copy labels, cron hold and cutover"},
    {"id": "copy_edges", "title": "Send refusal, resume warning and removal of a copy"},
    {"id": "trust_offer", "title": "Trust offer at import and at workspace start"},
    {"id": "first_run_screens", "title": "First-run screen naming (#2047)"},
    {"id": "sign_in_gate", "title": "Sign-in before agents (#2102)"},
    {"id": "whole_move_e2e_docs", "title": "Whole-move scenario, Windows check and docs"}
  ]
}
```

## Phase Breakdown

All paths below are relative to the repository root. Abbreviations:
- `agent-farm/` is `packages/codev/src/agent-farm/`.
- `codev-lib/` is `packages/codev/src/lib/` (for example `codev-lib/harness-checks.ts` and
  `codev-lib/sqlite.ts`, which holds `openDatabase`).

Unit tests live in `agent-farm/__tests__/` and run under the default vitest config
(`pnpm --filter @cluesmith/codev test`, the porch `tests` check). End-to-end tests are
`*.e2e.test.ts` under `packages/codev/src/`, run under `vitest.e2e.config.ts`, which CI runs in
`.github/workflows/test.yml`. Playwright page tests for this project match `**/spec-2104-*.test.ts`
under `agent-farm/__tests__/e2e/`.

**Test isolation, for every phase.** No test touches the person's Tower, home directory or accounts.

- Every function that reads a home directory, the Tower state directory or `global.db` takes those
  roots, or the database handle, as parameters. Tests pass `mkdtemp` directories and scratch
  databases; production passes `os.homedir()`, `AGENT_FARM_DIR` and the real handles.
- Database tests use a scratch database through the existing migration runner, as
  `spec-2093-migration-v23.test.ts` does.
- Tower-level tests use `__tests__/helpers/tower-test-utils.ts` `startTower`. It sets
  `CODEV_AGENT_FARM_DIR`, `AF_TEST_DB` and `SHELLPER_SOCKET_DIR`, and turns the Site Manager off.
- Harness CLIs are stubs, through `CODEV_TOWER_HARNESS_PATH` (`servers/site-status.ts`).
- Git runs with `GIT_CONFIG_GLOBAL=/dev/null`.
- Fixtures carry no real conversation, account name or machine path. Transcripts are generated with
  synthetic ids and with paths under the test's scratch root.
- **Playwright page tests run only through `playwright.site-manager.config.ts`.** It starts fresh
  Towers on a throwaway port with directories of their own, and refuses port 4100.
  `playwright.config.ts` may reuse the live Tower, so this project adds `'**/spec-2104-*.test.ts'`
  to its `SITE_MANAGER_SUITE` constant. That one edit makes the default config ignore these tests
  and the Site Manager config run them. CI already runs that config (`dashboard-e2e.yml`:
  `playwright test --config playwright.site-manager.config.ts`), so no new CI step is needed.
- `vitest-setup.ts` already pins the whole run to a sandbox.

### Phase 1: Copy state in global.db

**Dependencies**: None

#### Objective

Add the state every later phase reads, and one place that answers "is this workspace a copy, and of
what?".

#### Files to Create / Modify

- `agent-farm/db/schema.ts`: `WORKSPACE_IMPORTS_SCHEMA`, with the spec's columns:
  - `workspace_path` (primary key), `source`, `exported_at`, `imported_at`, `archive_sha256`;
  - `conversation_folders`, `trust_offer`, `trust_answered_at`, `cutover_at`.

  It is embedded in `GLOBAL_SCHEMA`, and `imported_from TEXT` is added to the `architect` and
  `builders` definitions there, so a fresh install and an upgraded one converge.
- `agent-farm/db/migrations.ts`: migration v24 (renumbered at merge), in one transaction:
  1. `CREATE TABLE` from the shared text;
  2. `ALTER TABLE architect ADD COLUMN imported_from TEXT`;
  3. the same for `builders`;
  4. the marker.

  It bumps `GLOBAL_CURRENT_VERSION`.
- `agent-farm/db/types.ts`: `DbWorkspaceImport`, and `imported_from` on the architect and builder row
  types.
- `agent-farm/types.ts`: `importedFrom?: ImportedFrom` on `ArchitectState` and `Builder`.
- `packages/types/src/workspace-copy.ts` (new, exported from the package index):
  - `ImportedFrom`: `{towerId: string|null, towerSlug: string|null, hostname: string, exportedAt: string}`;
  - `WorkspaceCopyOf`: the same shape, the spec's `copyOf`;
  - `formatCopyLabel(copyOf)`: the one formatter for `copy of <tower> · not cut over`, so the CLI and
    the page cannot word it differently.

  They live in `codev-types` because the CLI, Tower and the dashboard all read them (#1189).
- `agent-farm/state.ts`:
  - **Read accessors take an optional database handle**, defaulting to `getDb()`:
    `getWorkspaceImport(ws, db?)` and `workspaceCopyOf(ws, db?)` (null unless a row exists with
    `cutover_at` NULL). Export passes its read-only handle, so it never opens the migrating
    `getGlobalDb()`.
  - Writers take the handle explicitly, for use inside the route's transactions:
    `insertWorkspaceImport(db, row)`, `setCutover(db, ws, at)`, `setTrustAnswered(db, ws, at)`.
  - **`setArchitect` and `setArchitectByName` change from `INSERT OR REPLACE` to
    `INSERT … ON CONFLICT(workspace_path, id) DO UPDATE`.** `OR REPLACE` deletes and re-inserts the
    row, which would silently wipe `imported_from` on every session-id write (`state.ts:136`,
    `:166`; a repository grep finds no other `INSERT OR REPLACE INTO architect|builders`).
    `upsertBuilder` already uses `ON CONFLICT DO UPDATE`, which leaves unlisted columns alone, and
    `setArchitectSessionId` is a plain `UPDATE`.
  - Reads map `imported_from` into `importedFrom`.
- `agent-farm/servers/workspace-removal.ts`: `purgeWorkspaceRecords` also deletes the workspace's
  `workspace_imports` row. Its count goes in `agent-farm/lib/workspace-removal-contract.ts`.

#### Deliverables

- [ ] Migration, schema text, row types, shared types and formatter, accessors.
- [ ] The architect upsert that preserves `imported_from`.
- [ ] The purge covers `workspace_imports`.
- [ ] Tests.

#### Acceptance Criteria

- [ ] A fresh database and a v23 database migrated forward have identical `workspace_imports`,
  `architect` and `builders` shapes. *(`__tests__/spec-2104-migration.test.ts`)*
- [ ] Session-id writes keep an architect's `imported_from`, through both `setArchitectSessionId` and
  `setArchitect`; `upsertBuilder` keeps a builder's. *(`__tests__/spec-2104-copy-state.test.ts`)*
- [ ] `workspaceCopyOf` returns null with no row and for a cut-over row, and the source otherwise. It
  works through a read-only handle. *(same file)*
- [ ] `formatCopyLabel` renders the slug, and `<hostname> (not connected to Codev Cloud)` when the
  slug is null. *(same file)*
- [ ] The removal purge deletes the `workspace_imports` row. *(extends the existing purge test)*
- [ ] Build and unit suite pass, with `state.test.ts`, `pir-832-migration.test.ts` and
  `bugfix-826-migration.test.ts` unchanged.

#### Test Plan

Unit tests against scratch databases.

### Phase 2: Workspace archive format library

**Dependencies**: None

#### Objective

A library that writes and reads the spec's archive format and enforces every rule that needs neither
the CLI, Tower nor git.

#### Files to Create / Modify

- `packages/codev/package.json`, `pnpm-lock.yaml`: add `tar-stream` 3.x (dependency), with types (a
  devDependency, or a local `.d.ts`).
- `agent-farm/lib/workspace-archive/manifest.ts` (new):
  - the `Manifest` type, with the spec's fields: `source`, `harnessVersions`, `includesEnv`,
    `trust`, `uncompressedBytes`, `checksums`, `excluded`, `conversations`, `agents`;
  - `FORMAT = 'codev-workspace-export'` and `FORMAT_VERSION = 1`;
  - `parseManifest(json)`, which refuses missing fields, unknown fields and an unknown
    `formatVersion`, naming the Codev version that made the archive.
- `agent-farm/lib/workspace-archive/writer.ts` (new): `createArchiveWriter(outPath)`.
  - It opens the output by exclusive create with mode `0600`, and pipes tar-stream's pack into gzip.
  - It offers `addFile(part, relPath, sourcePath, {jsonlTruncate})`, `addSymlink`, `addDir` (empty
    directories too) and `addJson(name, value)`.
  - Names longer than ustar's 100 bytes use pax headers.
  - It hashes each entry's bytes as they are written, and keeps the ordered per-part
    `(path, type, size, sha256)` list.
  - `finish(manifestFields)` writes `manifest.json` last, so its checksums and `uncompressedBytes`
    describe exactly what was written. The reader does not depend on its position.
- `agent-farm/lib/workspace-archive/reader.ts` (new): one `ArchiveReader` per opened archive.
  - **Both passes read the same open file descriptor**, so a path swapped after validation is never
    read.
  - **Validation pass** (`validate()`, writes nothing). It refuses:
    - an absolute name, a `..` segment, or a name outside `manifest.json`, `rows.json`,
      `workspace/` or `conversations/claude/`;
    - a hard link, a character or block device, or a FIFO;
    - a duplicate name;
    - **any entry — file, directory or symlink — whose name has an earlier symlink entry's name as a
      path prefix.** The reader keeps the set of symlink names seen.
    - a checksum mismatch, or a computed total that differs from `uncompressedBytes`.

    It returns the parsed manifest, `rows.json`, the per-entry list and the computed total.
  - **Extraction pass** (`extractPart(part, destRoot)`). It **repeats every check of the validation
    pass on each entry as it extracts**, and compares each entry's type, size and sha256 with the
    validated list. It also computes the whole file's sha256 from the bytes it reads, which becomes
    `archive_sha256`. Any difference stops extraction with a refusal; the caller then rolls back
    (Phase 6). It never follows a symlink when writing: it checks with `lstat`, opens files with
    `O_CREAT|O_EXCL` (and `O_NOFOLLOW` where the platform has it), and creates symlinks as links.
- `agent-farm/lib/workspace-archive/exclusions.ts` (new):
  - `credentialFileRule(relPath, readText)`: the spec's deny list, including the
    `.npmrc`/`.yarnrc.yml` token-key check;
  - `isEnvFile(relPath)`;
  - `DEPENDENCY_FOLDER_NAMES`. The "only when git ignores it" half is applied in Phase 3.
- `agent-farm/lib/workspace-archive/jsonl.ts` (new): `lastCompleteLineLength(path)`.

#### Deliverables

- [ ] Writer, reader (validation and extraction), manifest parser, exclusion rules, `.jsonl`
  truncation.
- [ ] The dependency declared and locked.
- [ ] Tests, including crafted archives built with tar-stream's `pack()` directly.

#### Acceptance Criteria

- [ ] A round trip (write, validate, extract) reproduces files, modes, symlinks as links, empty
  directories, and an entry name over 100 bytes (`workspace/.builders/<long id>/…`). The manifest is
  exact. *(`__tests__/spec-2104-archive.test.ts`)*
- [ ] **Readable by standard `tar`**: `tar -tzf` lists every entry of a written archive, including
  the long name. The test is skipped, and says so, where no `tar` binary exists. *(same file)*
- [ ] Each crafted archive is refused by validation before any write, naming the entry, one test
  each:
  - an absolute name; a `..` name; a name outside the four roots;
  - a hard link; a device; a FIFO; a duplicate;
  - a **file**, a **directory** and a **symlink**, each under an earlier symlink;
  - a bad checksum; a `uncompressedBytes` mismatch;
  - an unknown `formatVersion`; an unknown manifest field.

  *(same file)*
- [ ] **Extraction re-validates**. Validation passes, then the archive's bytes are changed in place
  through a second handle before extraction: extraction refuses at the changed entry. A path
  swapped after validation is not read (the same descriptor is used). *(same file)*
- [ ] Checksums are over the written bytes: a source file that changes between stat and write still
  yields an archive that validates. *(same file)*
- [ ] A `.jsonl` with a partial last line is written up to its last newline. *(same file)*
- [ ] Every deny-list pattern matches its spec example, and the near misses do not: `key.pub` is
  kept; `id_ed25519` is excluded; an `.npmrc` with only `registry=` is kept; one with `_authToken=`
  is excluded. *(`__tests__/spec-2104-exclusions.test.ts`)*
- [ ] The output is created with mode `0600`, and an existing file is not overwritten. *(archive
  test)*
- [ ] Build and unit suite pass.

#### Test Plan

Pure unit tests on `mkdtemp` trees and crafted archives.

### Phase 3: Export selection — rows, workspace walk, conversations, trust, source

**Dependencies**: Phases 1, 2

#### Objective

The pure selection functions export needs, each tested on its own, with no CLI wiring yet.

#### Files to Create / Modify

- `agent-farm/lib/workspace-export/rows.ts` (new): `readExportRows(db, ws, harnessOf)`.
  - It takes a **read-only** handle, opened by the caller with
    `openDatabase(path, { readonly: true })` from `codev-lib/sqlite.ts`.
  - It reads the four tables in one read transaction, with runtime columns dropped, and `cron_tasks`
    reduced to `task_name` and `enabled`.
  - It applies C8, using the caller's carried-session map.
  - It also returns the held-mail count, and the copy state through `workspaceCopyOf(ws, db)`.
  - The architect harness comes from `cmd`, via `detectHarnessFromCommand` (`utils/harness.ts`).
- `agent-farm/lib/workspace-export/walk.ts` (new): `walkWorkspace(root, opts)`.
  - It walks with `lstat`, never following links.
  - A dependency-folder name is excluded only when `git check-ignore` says git ignores it. Paths
    are batched through `--stdin`, per repository: the main checkout and each worktree.
  - It applies the deny list, `.env*` (unless `includeEnv`) and the `--exclude` patterns
    (gitignore-style).
  - It skips the output file and special files, and reports them.
  - It reports each excluded folder with its byte total, and each excluded credential file with
    whether git tracks it (`git ls-files --error-unmatch`).
- `agent-farm/lib/workspace-export/conversations.ts` (new):
  `selectConversations(projectsRoot, ws, knownPaths)`.
  - It applies the spec's per-session rule, using `encodeClaudeProjectDir` from
    `utils/claude-session-discovery.ts`. Those discovery functions already accept a `homeDir`
    option, and `projectsRoot` is passed in.
  - It reads each transcript's `cwd` values line by line.
  - It returns the carried files, the per-folder "other content" decision, the uncarried count, and
    the per-path session map used for C8 and the per-agent lines.
- `agent-farm/lib/claude-trust.ts` (new): `readTrustFlags(home, paths)`. It returns only
  `projects[<path>].hasTrustDialogAccepted` booleans, as `{path, trusted}`. A missing, unreadable or
  malformed file returns none, with a reason. Phase 9 adds the writer and the listing to this file.
- `agent-farm/lib/cloud-config.ts`: `readSourceIdentity(stateDir)` (new, narrow, root-injected). It
  returns only `{towerId, towerSlug}` from `<stateDir>/cloud-config.json`, null when absent or
  deregistered. It never returns, logs or copies any other field. `readCloudConfig()` is not used by
  export.

#### Deliverables

- [ ] The five selection functions.
- [ ] Their tests.

#### Acceptance Criteria

- [ ] Rows: exact columns per table; no other table serialized; `cron_tasks` reduced to two columns;
  C8 (a session-capable sibling with no carried session is left out and named, while `main` keeps a
  NULL `session_id`); held-mail count. A write through the same handle throws (read-only).
  *(`__tests__/spec-2104-export-selection.test.ts`)*
- [ ] Walk:
  - each exclusion applies, and a tracked `build/` is kept;
  - an excluded folder's byte total is reported;
  - a tracked excluded credential file is reported as tracked;
  - a symlink out of the workspace is kept as a link;
  - a FIFO is skipped and named.

  *(same file)*
- [ ] Conversations: the `/x/ws` vs `/x/ws-other` prefix pair; the `/x/a.b` vs `/x/a-b` same-name
  collision; no `cwd`; mixed `cwd`; a hashed (over-200-character) name; `memory/` carried only when
  the folder is unambiguous. *(same file)*
- [ ] Trust: only the booleans are returned; an absent or malformed file returns none, with the
  reason. *(same file)*
- [ ] Source identity: only `towerId` and `towerSlug`, with null for a deregistered or absent config.
  A canary `api_key` never appears in the return value. *(same file)*
- [ ] Build and unit suite pass.

#### Test Plan

Unit tests on scratch git workspaces (`git init`, a worktree, `.af-cron/`), scratch databases and
scratch homes with synthetic transcripts.

### Phase 4: afx workspace export command

**Dependencies**: Phases 2, 3

#### Objective

`afx workspace export [workspace] [--output <file>] [--include-env] [--exclude <pattern>]…` per spec
X1–X8, composing Phase 3's functions with Phase 2's writer.

#### Files to Create / Modify

- `agent-farm/cli.ts`: register `workspace export` in the `workspaceCmd` group, in the existing
  pattern (`cli.ts:96-250`).
- `agent-farm/commands/workspace-export.ts` (new):
  - **Windows** is refused first (`isWindows()`).
  - **Workspace resolution** is by path or address name, or by the current directory. It uses the
    lookup `afx workspace remove` uses, against the read-only handle.
  - **X3 refusals**:
    - the workspace path is, or holds, the home directory, the state directory, `~/.claude`,
      `~/.codex`, `~/.config` or `~/.ssh`;
    - credentials in git remotes or `http.extraheader`, read through `git config --get-regexp` with
      the read-only runner `runGit` that `commands/workspace-remove.ts` exports;
    - the folder is not the top of a repository;
    - a known path whose real path differs from the stored one;
    - the workspace is a copy.
  - **Writing the archive**: through Phase 2's writer.
  - **Manifest**: built with `harnessVersions` (`claude --version`, null on failure).
  - **X2 output**:
    - one line per agent;
    - the excluded credential files by path, with the git-tracked note;
    - the `.env*` files (excluded, or included with `--include-env`);
    - the excluded folders with byte totals;
    - the held-mail count;
    - the sensitivity note.

#### Deliverables

- [ ] The command.
- [ ] Tests X1–X8.

#### Acceptance Criteria

- [ ] X1: resolution by path, by name and by the current directory; an unknown workspace names
  `afx workspace list`; the output file is `0600`. *(`__tests__/spec-2104-export.test.ts`)*
- [ ] X2: the output lists each excluded credential file by path, with the git-tracked note for a
  tracked one. It lists each excluded folder with its byte total, and each `.env*` file. *(same
  file)*
- [ ] X3: one test per refusal, with the platform refusal driven through `isWindows()`'s test
  override. *(same file)*
- [ ] X6: a row dump of every table, and a listing with mtimes of the workspace, are identical before
  and after export, except for the output file. *(same file)*
- [ ] X7: export of a workspace with a transcript being appended (a partial last line) succeeds, and
  the archive validates. *(same file)*
- [ ] **X8 canaries.** Canaries are planted in:
  - the scratch `cloud-config.json` (`api_key`), `local-key`, `machine-id` and
    `ide-connection-token`;
  - `<home>/.claude/.credentials.json`;
  - every key of `<home>/.claude.json` except the trust boolean;
  - `<home>/.codex/auth.json`;
  - the workspace's `.env` and `.env.local`;
  - one file per deny-list pattern;
  - a git-ignored `node_modules` file;
  - a `cron_tasks.last_output` row.

  A byte scan of the decompressed archive finds none of them. With `--include-env` it finds the two
  `.env` canaries and nothing else. *(same file)*
- [ ] A stopped workspace with no builder rows says so. *(same file)*
- [ ] Build and unit suite pass.

#### Test Plan

Integration tests that call the command's function with injected roots, over scratch workspaces,
state directories and homes. The built CLI is exercised end to end in Phase 12's scenario.

### Phase 5: Import validation and Tower import route

**Dependencies**: Phases 1, 2, 3 (validation reuses Phase 3's known-path rule)

#### Objective

Everything import decides without touching the filesystem, and the Tower route that writes the rows:
- **row validation** (spec I2a);
- **trust-list validation** (F2);
- the path's platform family (I3);
- the never-overwrite checks for rows and the address name (I4);
- the single transaction (I5), the first messages (C3) and C8.

#### Files to Create / Modify

- `packages/types/src/workspace-import.ts` (new, exported from the index). These are the **wire
  types**, in `codev-types` as the spec requires:
  - the route paths `IMPORT_RECORDS_ROUTE = '/api/workspaces/import-records'` and
    `CUTOVER_ROUTE = '/api/workspaces/cutover'`;
  - the import request: validated rows, the manifest source and `exportedAt`, `archiveSha256`,
    `conversationFolders`, `trustOffer`, `dryRun`, and `answerTrust` (`{at}`) for recording the
    offer's answer;
  - the import response: ok, or refusals with a code and a named item;
  - the cutover request and response;
  - the activation response's `held` entries, which Phase 11 fills.
- `agent-farm/lib/workspace-import/validate.ts` (new): `validateRows(rows, manifest, carried)` and
  `validateTrustList(trust, knownPaths)`, per the spec's Row validation and F2:
  - exact columns, types and sizes;
  - one `workspace_path`;
  - schema-CHECK enums;
  - agent-name grammar, and the address-name rules from `utils/workspace-address.ts`;
  - `session_id` UUID shape;
  - `worktree` containment and the `spawned_by_architect` reference;
  - uniqueness;
  - session-id and transcript consistency, applying C8.
- `agent-farm/lib/workspace-import/first-message.ts` (new): `firstMessageText(source, exportedAt,
  carried)` (spec C3), with and without the scheduled-task paragraph.
- `agent-farm/servers/workspace-import.ts` (new), registered in `agent-farm/servers/tower-routes.ts`
  beside `REMOVE_RECORDS_ROUTE`: `handleImportRecords`.
  - It validates again everything it is given; it never trusts the CLI.
  - `dryRun` reports every row and address-name refusal.
  - Otherwise it runs one `db.transaction`:
    1. Refuse on any existing row for the path in `known_workspaces`, `architect`, `builders`,
       `cron_tasks` or `workspace_imports`. The primary keys enforce the same.
    2. Re-check the address-name rules.
    3. Insert, with explicit SQL: `known_workspaces`; `architect` and `builders` (runtime columns
       reset, `imported_from` set); `cron_tasks` (`id` by `getTaskId`); and `workspace_imports`.
    4. Enqueue one held first message per imported architect, through `enqueue` in
       `agent-farm/db/mailbox.ts` (reason `no-live-pty`).

    Rows do not go through `registerKnownWorkspace`, which only updates timestamps, nor through
    `upsertBuilder`, which derives the workspace from the worktree.
  - It also records `answerTrust`, which sets `trust_answered_at`.

#### Deliverables

- [ ] Wire types, validators, first-message text, the route.
- [ ] Tests.

#### Acceptance Criteria

- [ ] I2a: a crafted `rows.json` is refused, one test per rule:
  - an unknown column; a missing column; a wrong type; an oversized value;
  - a second `workspace_path`; an out-of-enum `status`; a bad agent name; a bad address name;
  - a non-UUID `session_id`;
  - a `worktree` outside the workspace; a dangling `spawned_by_architect`;
  - a duplicate primary key.

  A `session_id` with no carried transcript is nulled for `main` and left out for a session-capable
  sibling (C8). *(`__tests__/spec-2104-import-validate.test.ts`)*
- [ ] F2: a trust list naming a path outside the archive's known paths, a duplicate, or a
  non-boolean is refused. *(same file)*
- [ ] I3: a Windows `workspacePath` is refused. *(same file)*
- [ ] I4 (rows): an existing row in each of the five tables, and an explicit address name taken, are
  each refused, naming the item. A basename shared with another workspace is accepted. `dryRun`
  lists all of them and writes nothing. *(`__tests__/spec-2104-import-route.test.ts`, scratch Tower)*
- [ ] I5: one transaction writes every row with `imported_from` and reset runtime columns, plus the
  `workspace_imports` row and one held mailbox row per architect. A failure injected before commit
  leaves no row. *(same file)*
- [ ] **C3 text**: the queued message carries the copy notice and the source. The scheduled-task
  paragraph is present when the architect's conversation was carried and absent when it was not.
  *(same file)*
- [ ] Build and unit suite pass.

#### Test Plan

Validator unit tests on generated rows; route tests on a scratch Tower (`startTower`).

### Phase 6: afx workspace import command

**Dependencies**: Phases 2, 4 (tests import real archives made by export), 5

#### Objective

`afx workspace import <archive> [--dry-run]`: the filesystem half and the output (spec I1, I2,
I3's path creation, I4's path and folder checks, I6, I7). The trust offer is left pending here and
made in Phase 9.

#### Files to Create / Modify

- `agent-farm/cli.ts`: register `workspace import`.
- `agent-farm/commands/workspace-import.ts` (new):
  1. **Refuse** on Windows, and when Tower is not running ("import needs Tower", as remove does).
  2. **Open** the archive once (`ArchiveReader`) and run `validate()`, then Phase 5's validators.
  3. **Disk space**: check the computed total against free space, through an injected
     `freeBytes(dir)` seam (default `fs.statfs` on the nearest existing ancestor).
  4. **Never-overwrite**: check the workspace path (anything there, an empty folder included) and
     each conversation folder locally; call the route with `dryRun` for rows and the address name.
     Report every refusal at once. `--dry-run` stops here and prints everything.
  5. **Writes, in order**:
     1. create missing parents, refusing with the reason if not permitted;
     2. claim the workspace path with a non-recursive `mkdir`, which fails if it exists;
     3. `extractPart('workspace', …)`;
     4. claim each conversation folder by exclusive `mkdir` and `extractPart('conversations', …)`;
     5. post the rows, with `archiveSha256` taken from the extraction pass and the trust offer
        pending.

     On any failure after the first claim, it removes exactly the folders it claimed, deepest first,
     and exits non-zero naming anything it could not remove.
  6. **I7 output**:
     - what was written, and what was not carried (from the manifest);
     - the source Tower, and the harness versions side by side;
     - the sign-in command, if the stub or real harness check says signed out;
     - **the first-run screens the agents will still show on this machine**, predicted from local
       state: onboarding and theme when `<home>/.claude.json` does not exist; folder trust for each
       carried path the target has not trusted; the bypass-permissions warning when the configured
       architect command passes `--dangerously-skip-permissions` and the target has not accepted
       it;
     - the trust offer's state (pending until Phase 9);
     - `afx workspace start`, and how cutover works.

#### Deliverables

- [ ] The command, rollback, and output.
- [ ] Tests.

#### Acceptance Criteria

- [ ] I1: refused on Windows and without Tower. *(`__tests__/spec-2104-import.test.ts`)*
- [ ] I2: each crafted archive from Phase 2 is refused with nothing written. *(same file)*
- [ ] I3: a missing parent is created, and an unwritable parent refuses with the path and the reason.
  *(same file)*
- [ ] I4 (filesystem): something at the path (an empty folder included), and an existing
  conversation folder for a builder worktree, are each refused and named. `--dry-run` reports every
  item and writes nothing. With two concurrent imports of one archive, exactly one succeeds and the
  other refuses at the path claim. *(same file)*
- [ ] I5 ordering: the conversation files exist before any row (asserted by failing the route on
  purpose and finding the files, then no rows). *(same file)*
- [ ] I6:
  - an injected `freeBytes` below the computed total refuses before any write;
  - an injected route failure after extraction removes exactly the claimed folders, while a
    pre-existing sibling folder under the same parent survives;
  - an archive changed in place between validation and extraction is refused at the changed entry,
    and the claimed folders are removed.

  *(same file)*
- [ ] I7: the output names the sign-in command when the harness stub says signed out, and lists the
  predicted first-run screens for a home with no `.claude.json` and for one that trusts some paths.
  *(same file)*
- [ ] Build and unit suite pass.

#### Test Plan

Integration tests over archives produced by Phase 4's export, with a scratch Tower for the route.

### Phase 7: Copy labels, cron hold and cutover

**Dependencies**: Phases 1, 5 (copies to label; the cutover route lives beside import's), 6

#### Objective

Spec C1 (every label), C2 (the cron hold) and C6 (cutover, per the owner's L1 ruling).

#### Files to Create / Modify

- **Labels (C1)**, all through `formatCopyLabel`:
  - `agent-farm/servers/tower-address-book.ts` and `packages/types/src/api.ts`: `copyOf` on
    `AddressBookWorkspace`, which `afx workspace list --json` prints;
  - `agent-farm/commands/workspace-list.ts`: the text label;
  - `agent-farm/servers/tower-routes.ts`: `handleListWorkspaces` (`GET /api/workspaces`), and the
    `DashboardState` builder (`tower-routes.ts:4144-4157`), each gaining `copyOf`;
  - `packages/types/src/api.ts`: `copyOf` on `DashboardState`;
  - `agent-farm/commands/status.ts`: the header line;
  - `agent-farm/commands/start.ts`: the banner;
  - `apps/web/src/components/App.tsx`: the label beside the workspace title.
- **Cron hold (C2)**:
  - `agent-farm/servers/tower-cron.ts`: `tick()` and `runStartupTasks()` skip a copy's tasks,
    through an injected `isCopy` in `CronDeps`. `getAllTasks()` and `handleCronList` mark them
    `held: 'copy until cutover'`.
  - `agent-farm/commands/cron.ts`: prints the held marker.

  A manual `afx cron run <task>` is the person's explicit action, not a firing, and is unchanged.
- **Cutover (C6)**:
  - `agent-farm/cli.ts`: `workspace cutover [workspace] [--yes]`.
  - `agent-farm/commands/workspace-cutover.ts` (new): refuse on Windows, for a non-copy, and for an
    already cut-over workspace; ask the prompt on a TTY, or require `--yes` off one; call
    `CUTOVER_ROUTE`; print the `afx workspace stop` command to run from `<path>` on the original's
    machine.
  - `agent-farm/servers/workspace-import.ts`: the cutover handler. In one transaction it sets
    `cutover_at` and enqueues one message per architect (C6 text). Nothing is sent to any other
    Tower.
- **Playwright**: `agent-farm/__tests__/e2e/spec-2104-copy-label.test.ts` (new) and
  `packages/codev/playwright.config.ts` (`SITE_MANAGER_SUITE` gains `'**/spec-2104-*.test.ts'`). The
  test runs under the Site Manager config's isolated Tower. It intercepts the workspace state
  response with `page.route` to add a `copyOf`, which tests the page's rendering; the data path is
  covered by the unit tests.

#### Deliverables

- [ ] Labels on every surface, the cron hold, and cutover (command and route).
- [ ] Unit tests and the Playwright test.

#### Acceptance Criteria

- [ ] C1: each surface shows the label for a copy, and nothing for a local or cut-over workspace.
  The surfaces are `workspace list` (text, and `--json` `copyOf`), `afx status`,
  `afx workspace start`, `GET /api/workspaces` and `DashboardState`.
  *(`__tests__/spec-2104-copy-labels.test.ts`)*
- [ ] C1 dashboard: the label renders in the workspace header at desktop width, and at 360 px
  without horizontal scroll. *(`spec-2104-copy-label.test.ts`, Playwright, Site Manager config;
  CI: `dashboard-e2e.yml`)*
- [ ] C2: with a fake clock, a copy's task is not run by `tick()` nor at startup; a cut-over
  workspace's task is run; the listing shows `held: copy until cutover`.
  *(`__tests__/spec-2104-cron-hold.test.ts`)*
- [ ] C6:
  - each refusal;
  - the prompt (on a pseudo-terminal, `node-pty`) and `--yes`; no `--yes` off a terminal refuses;
  - after cutover the label clears and `tick()` runs the task;
  - one queued message per architect;
  - the printed command;
  - the peer sender is stubbed and asserted never called.

  *(`__tests__/spec-2104-cutover.test.ts`)*
- [ ] Build and unit suite pass.

#### Test Plan

Unit tests on scratch databases and a scratch Tower; the cron scheduler is driven with a fake clock
through `CronDeps`; one Playwright test.

### Phase 8: Send refusal, resume warning and removal of a copy

**Dependencies**: Phases 1, 6, 7

#### Objective

Spec C5, C4 and C7.

#### Files to Create / Modify

- **C5**:
  - `agent-farm/servers/tower-routes.ts` `handleSend`, in the `NOT_FOUND` → `resolveAgentInRegistry`
    branch (`tower-routes.ts:2958-2985`). When the target is a builder whose row has
    `imported_from` and whose workspace is a copy, it answers
    `409 { error: 'STOPPED_IMPORTED', message }` with the spec's text, in place of `holdAndRespond`.
  - `agent-farm/commands/send.ts`: prints the message and exits non-zero.

  Every other branch is unchanged.
- **C4**: `agent-farm/commands/spawn.ts`, on the `--resume` path before `discoverResumeSession`.
  When the builder's row has `imported_from` and the workspace is a copy, it prints the warning
  naming the source Tower, then continues.
- **C7**:
  - `agent-farm/lib/workspace-removal-contract.ts`: `WorkspaceRemovalCheck` gains
    `importRecord?: { copy: boolean; conversationFolders: string[] }`, filled by
    `servers/workspace-removal.ts`.
  - `agent-farm/commands/workspace-remove.ts`: the report lists the folders. For a copy, it deletes
    them after the tree, with the same link-safe deletion it uses for the tree. For a cut-over
    workspace, it lists them as kept.

#### Deliverables

- [ ] The send refusal, the resume warning, and the removal extension.
- [ ] Tests.

#### Acceptance Criteria

- [ ] C5: a send to a stopped imported builder of a copy is refused with the text and a non-zero
  exit. After cutover the same send is held as today (`no-live-pty`), and a local stopped builder is
  held as today. *(`__tests__/spec-2104-send-refusal.test.ts`)*
- [ ] C4: the warning is printed on `--resume` of an imported builder in a copy, and not after
  cutover or for a local builder. *(`__tests__/spec-2104-resume-warning.test.ts`)*
- [ ] C7: removing a copy deletes exactly the recorded folders and leaves a sibling conversation
  folder alone. Removing a cut-over workspace keeps the folders and lists them. The import row is
  purged in both cases. *(`__tests__/spec-2104-remove-copy.test.ts`)*
- [ ] Build and unit suite pass.

#### Test Plan

Route-level tests on a scratch Tower; the CLI functions are driven directly.

### Phase 9: Trust offer at import and at workspace start

**Dependencies**: Phases 3 (`readTrustFlags`), 5 (`answerTrust`), 6, 7 (`start.ts` banner)

#### Objective

Spec F2 in full: the offer made once at import on a terminal, or deferred once to the next
`afx workspace start` on a terminal. It shows what trusting will let run, read at the time of
asking. It writes one key, atomically, read back, and only on a yes. Tower and agents never make
the offer.

#### Files to Create / Modify

- `agent-farm/lib/claude-trust.ts`:
  - `writeTrustFlags(home, paths)`: sets only `hasTrustDialogAccepted` to true, where the entry is
    absent or false. It writes a temporary file in the same folder and renames it, keeping the mode.
    It refuses a file that is not valid JSON or whose `projects` is not an object. It reads the file
    back and returns the paths whose value did not hold.
  - `trustOfferListing(paths)`: for each path, the MCP server names in `.mcp.json`, and the hook
    events with their commands in `.claude/settings.json` and `.claude/settings.local.json`, read
    from disk at the time of the call.
  - `runTrustOffer(io, …)`: the prompt itself, default No. It has an injected TTY check, so tests
    drive both cases.
- `agent-farm/commands/workspace-import.ts`: after a successful import, it calls `runTrustOffer`
  only when stdin and stdout are TTYs and `<home>/.claude.json` exists. It records the answer
  through the route's `answerTrust`. Otherwise the offer stays pending, and the output says so.
- `agent-farm/commands/start.ts`: after activation, if the workspace has a pending offer and stdin
  and stdout are TTYs, it calls `runTrustOffer`. The listing is read now, and the answer is
  recorded. Off a terminal it prints that the offer is pending. This code lives only in the CLI
  command, so Tower's own activations (reconcile, the dashboard) never reach it.

#### Deliverables

- [ ] The writer, the listing, the prompt, and both call sites.
- [ ] Tests.

#### Acceptance Criteria

- [ ] On a pseudo-terminal (`node-pty`), import offers once and lists an `.mcp.json` server and a hook
  command:
  - "no" leaves `.claude.json` byte-identical;
  - "yes" changes only those keys;
  - a malformed `.claude.json` is not written, and the output says so;
  - a value that does not hold on read-back (simulated by a concurrent rewrite) is reported.

  *(`__tests__/spec-2104-trust.test.ts`)*
- [ ] Off a terminal, import makes no offer, and `trust_answered_at` stays NULL with the offer
  pending. *(same file)*
- [ ] Deferred:
  - `afx workspace start` on a pseudo-terminal offers once, and the listing shows a hook added to the
    workspace after import;
  - a second start does not offer;
  - a start off a terminal leaves it pending;
  - activation through the Tower route without the CLI never offers.

  *(same file)*
- [ ] Build and unit suite pass.

#### Test Plan

Pseudo-terminal tests with fixed terminal size, waiting on output text rather than time; scratch
homes.

### Phase 10: First-run screen naming (#2047)

**Dependencies**: None among this plan's phases. Placed here so Phase 11 can reuse its sign-in
recognizer.

#### Objective

Spec F1. For Claude Code, positively identify the folder-trust question, the onboarding and theme
screens, the bypass-permissions warning and the sign-in screen, and name them on every surface.
Unrecognised screens, and Codex and OpenCode screens, keep today's wording.

#### Files to Create / Modify

- `agent-farm/servers/first-run-screens.ts` (new):
  - `recognizeFirstRunScreen(harness, screenText): FirstRunScreen | null`, where `FirstRunScreen` is
    `'folder-trust' | 'onboarding' | 'bypass-permissions-warning' | 'sign-in'`. Each recognizer
    requires more than one distinctive line of its screen.
  - The words: `waiting for your answer in its terminal: <what>` and `waiting for you to sign in`.
- `agent-farm/__tests__/fixtures/first-run/` (new): synthetic recorded screens for each Claude Code
  screen, drawn from the shapes of `fixtures/site-manager-readiness/claude-trust.not-ready.txt` and
  `claude-firstrun.not-ready.txt`, with scratch paths. Negatives: an idle composer, and a transcript
  that quotes the trust question.
- `agent-farm/servers/site-manager.ts`: the readiness reading's `not-ready` carries the recognised
  screen, and `notReadyReason` uses the named words. `afx manager status`, `afx site` and
  `GET /api/site` (through `servers/site-status.ts`) carry that reason.
- `agent-farm/servers/site-manager-presence.ts`: `siteManagerHoldNote` uses the named words.
- `agent-farm/db/types.ts` `MailboxGateDetail`: new values `first-run:folder-trust`,
  `first-run:onboarding`, `first-run:bypass-permissions-warning` and `sign-in`. The column has no
  CHECK, so no migration is needed. `packages/sdk/src/hold-verdict.ts`: `formatVerdict` renders them
  as the named words. `isUnverifiableVerdict` is an allow-list, so they are already on its
  self-clearing side; a test pins that.
- `agent-farm/servers/render-gate.ts` (where the Claude Code verdict's detail is set): when the
  verdict is busy, the recognizer runs on the same screen, and a recognised screen sets the detail.
- `agent-farm/commands/status.ts`: an architect or builder whose latest hold detail names a first-run
  screen shows the words.
- `apps/web/src/pane/SiteManagerPane.tsx`: the header shows the named words and the way to answer
  (its pane).
- `agent-farm/__tests__/helpers/site-manager-stub-screens.mjs`: the existing `trust` screen is kept.
  Recognizer-matching `onboarding` and `sign-in` screens are added for the page test.
- `agent-farm/__tests__/e2e/spec-2104-first-run-pane.test.ts` (new, matched by the
  `SITE_MANAGER_SUITE` edit from Phase 7): the stub Site Manager draws the trust screen, and the pane
  at 360 px shows the full instruction without truncation.

#### Deliverables

- [ ] Recognizers, fixtures, wording on every surface, the new gate details.
- [ ] Unit tests and a Playwright test.

#### Acceptance Criteria

- [ ] Each fixture is recognised as its screen, and the negatives are not.
  *(`__tests__/spec-2104-first-run-screens.test.ts`)*
- [ ] Each surface carries the words for a recognised screen, and today's wording for an
  unrecognised one: `afx manager status`, `afx site`, `GET /api/site`, `afx status`, and the mail
  hold detail through `formatVerdict`. *(same file; existing Site Manager tests updated where their
  expected text changes)*
- [ ] The Site Manager pane at 360 px shows the full instruction. *(Playwright,
  `spec-2104-first-run-pane.test.ts`, Site Manager config)*
- [ ] `isUnverifiableVerdict` is false for each new detail. *(sdk hold-verdict tests)*
- [ ] Build and unit suite pass.

#### Test Plan

Fixture-driven unit tests; one Playwright page test on the isolated Tower.

### Phase 11: Sign-in before agents (#2102)

**Dependencies**: Phase 10 (the sign-in recognizer, for S2's restart)

#### Objective

Spec S1–S3.

#### Files to Create / Modify

- `agent-farm/servers/sign-in-gate.ts` (new): `SignInGate`.
  - `mayStart(harnessName)` returns `'yes'`, `'no'` or `'unknown'`. It reads the refresher's
    snapshot, and awaits one check if the harness has not been checked yet. Only an explicit
    `signedIn: false` is `'no'`.
  - `holdBack(key, harnessName, start)` keeps held-back starts in memory.
  - While any start is held, a **gate-owned 30 s timer** calls the refresher's `refreshHarness(name)`
    and reads the snapshot. On a transition to signed in, it runs the held starts. It also restarts
    each live terminal of that harness whose screen the Phase 10 recognizer reads as `sign-in`.
- `agent-farm/servers/site-status.ts` `HarnessRefresher`: `refreshHarness(name)` re-checks one
  harness on demand. The 10-minute cycle is unchanged.
- The start sites that consult the gate:
  - `agent-farm/servers/tower-instances.ts`: `launchInstance` (`main` and the sibling respawn) and
    `addArchitect`;
  - `agent-farm/servers/tower-utils.ts`: the crash relaunch (#2066);
  - `agent-farm/servers/site-manager.ts`: the Site Manager's start.

  Harness names are resolved as Tower resolves them: architects by `shell.architectHarness`, else
  `detectHarnessFromCommand` (`utils/harness.ts`); the Site Manager by
  `resolveSiteManagerShell(...).harnessName` (`utils/config.ts`).
- Surfaces:
  - the activation response's `held` entries (the type from Phase 5), printed by `afx workspace
    start`;
  - `afx status`;
  - the Site Manager state `not signed in`, with the command, in `afx manager status`, `afx site`
    and `GET /api/site`.

  The commands are `claude auth login` and `codex login`.
- `agent-farm/commands/spawn.ts`: near the retired-harness check (`spawn.ts:965`), it runs
  `checkHarness` (`codev-lib/harness-checks.ts`) for the builder harness's name, and refuses on
  `signedIn: false` with the command.
- **Across a Tower restart.** Held starts are not persisted. At boot, the Site Manager goes through
  the gate again as part of Tower's normal start: it is started if signed in, and held if not. A
  workspace whose architects were held is not started again on its own; `afx workspace start`
  output says that starting it again is needed.

#### Deliverables

- [ ] The gate, `refreshHarness`, the start-site checks, the surfaces, and the spawn refusal.
- [ ] Tests with stub harness CLIs.

#### Acceptance Criteria

- [ ] S1: with a stub `claude` reporting `loggedIn: false`, the Site Manager and an architect are not
  started, and each surface shows `not signed in` with `claude auth login`. With the check unknown
  (no stub, or OpenCode), they start as today. *(`__tests__/spec-2104-sign-in-gate.test.ts`)*
- [ ] S2: with fake timers, flipping the stub to signed in starts every held-back agent within 60 s,
  and restarts a terminal whose screen fixture reads as `sign-in`. *(same file)*
- [ ] S2 across a restart, two separate cases:
  - after a simulated restart with the stub signed in, the **Site Manager is started at boot**;
  - with it signed out, the Site Manager is held;
  - in both cases, a previously held **workspace** is not started until `afx workspace start` runs
    again.

  *(same file)*
- [ ] S3: `afx spawn` refuses with the command when the builder-harness stub reports signed out.
  *(same file)*
- [ ] The existing Tower lifecycle tests pass unchanged. Under tests, checks are disabled or unknown
  unless `CODEV_TOWER_HARNESS_PATH` is set, so the gate answers `'unknown'`.
- [ ] Build and unit suite pass.

#### Test Plan

Unit tests with fake timers and stub harness CLIs on a scratch Tower.

### Phase 12: Whole-move scenario, Windows check and docs

**Dependencies**: Phases 1–9, 11

#### Objective

Spec E1 (E2E-1, with the builder path the spec's C4 points at) and E2, plus docs.

#### Files to Create / Modify

- `packages/codev/src/agent-farm/__tests__/spec-2104-workspace-move.e2e.test.ts` (new), under
  `vitest.e2e.config.ts` (CI: `test.yml`).
  - **Setup.** There are two scratch environments, A and B. Each has its own state directory, home,
    Tower port and stub harness CLIs, and the `claude` stub records its arguments.
  - **Workspace path.** A random directory under a root that A and B share, outside the temp
    directory's test-artifact rule (`tower-utils.ts:107-116`, `tower-instances.ts:246-248`), and
    real-pathed.
  - **The workspace in A** has:
    - a builder worktree, registered with a builder row;
    - a synthetic transcript in that worktree's conversation folder;
    - an `.af-cron/` task;
    - an `architect` row with a carried transcript.
  - **Steps**, all through the built CLI (`bin/afx.js`, as `spec-2041-lifecycle.e2e.test.ts` runs
    it):
    1. export from A;
    2. remove the folder;
    3. `import --dry-run`, then `import`, into B;
    4. **the worktree works**: `git -C <ws>/.builders/<id> status` succeeds, and
       `git -C <ws> worktree list` names it;
    5. `afx workspace start` in B launches the `claude` stub with `--resume <session_id>`. Then:
       - the row's `session_id` is unchanged;
       - the first message is queued;
       - the cron task is held;
       - `copyOf` is present;
    6. `afx spawn <id> --resume` in B prints the copy warning (C4) and launches the builder stub
       with `--resume <the carried builder session>`;
    7. the C5 send refusal, using a second imported builder that stays stopped;
    8. `afx workspace cutover --yes`, after which the label clears and the cron task is released.

  If driving `afx spawn --resume` in this harness proves infeasible, the builder tells the architect
  before weakening step 6. It is not silently replaced by a lower-level call.
- **Windows.** The refusals are covered by each command's unit tests through `isWindows()`'s
  override. The PR dispatches the Windows workflow and links the run, as CLAUDE.md requires for
  Tower-lifecycle changes:
  `gh workflow run windows.yml --ref builder/spir-2104 -f purpose='spec 2104: export/import/cutover refuse on Windows; sign-in gate in Tower lifecycle' -f suites=true`.
- **Docs**:
  - `codev/resources/commands/agent-farm.md` and `codev-skeleton/resources/commands/agent-farm.md`:
    `workspace export`, `import` and `cutover`; `afx spawn`'s sign-in refusal; `afx send`'s refusal
    for a stopped imported builder;
  - `codev/resources/commands/overview.md` and its skeleton twin;
  - `.claude/skills/afx/SKILL.md`, `codev-skeleton/.claude/skills/afx/SKILL.md` and
    `codev-skeleton/.codex/skills/afx/SKILL.md`;
  - `codev/resources/arch.md`: `workspace_imports` and copy state;
  - `CHANGELOG.md`.

  `codev-skeleton/roles/site-manager.md` mentions `afx workspace remove`. It is checked, and left as
  is unless what it says is no longer true.

#### Deliverables

- [ ] The E2E-1 test, the Windows workflow run, and the docs in both trees.

#### Acceptance Criteria

- [ ] E1: E2E-1 passes locally and in CI's e2e job.
- [ ] E2: export, import and cutover each refuse at once under the Windows override (unit tests from
  Phases 4, 6 and 7), and the Windows run is linked in the PR.
- [ ] A repository-wide grep for `workspace export|workspace import|workspace cutover` finds every
  doc listed, and the docs match each command's `--help`.
- [ ] Build, unit suite and e2e suite pass.

#### Test Plan

The e2e scenario. The docs are reviewed against `--help`.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| Another project takes migration v24 first | High | Low | Renumber at merge; the migration is one self-contained block plus its test. |
| `INSERT OR REPLACE` drops `imported_from` | Was certain | Medium | Phase 1 converts both architect writers and tests that session-id writes keep the column. |
| An archive is swapped or edited between validation and extraction | Low | High | One file descriptor for both passes, and extraction re-runs every check and compares hashes (Phase 2). The rollback removes what was claimed (Phase 6). |
| tar-stream does not guard paths itself | Certain (by design) | High | It is used as a header codec only. Codev's reader validates and writes every entry (Phase 2), with crafted-archive tests. |
| A Playwright test reaches the live Tower | Was likely | High | Every spec-2104 page test matches `SITE_MANAGER_SUITE`, which runs only on the isolated config that refuses port 4100. |
| The sign-in gate holds an agent on a wrong "signed out" | Low | Medium | Only an explicit `signedIn: false` holds; unknown starts as today. |
| The first-run recognizer misfires on a quoted transcript | Medium | Low | Multi-line signatures, and a negative fixture. |
| Pseudo-terminal prompt tests are flaky | Medium | Low | One prompt per test, a fixed size, and waiting on output text. |
| `afx spawn --resume` is heavy to drive in the e2e harness | Medium | Medium | Planned with the real command; any weakening goes to the architect first. |
| Two decompression passes slow a large import | Certain | Low | Accepted. The validation pass is what I2 and I6 require. |

## Documentation Updates

Phase 12:
- `codev/resources/commands/agent-farm.md` and `overview.md`, and their `codev-skeleton/` twins;
- the afx skill in `.claude/skills/`, `codev-skeleton/.claude/skills/` and
  `codev-skeleton/.codex/skills/`;
- `codev/resources/arch.md`, for the new state;
- `CHANGELOG.md`.

The hot-tier `arch-critical.md` and `lessons-critical.md` are considered at the Review phase, through
the `update-arch-docs` skill.
