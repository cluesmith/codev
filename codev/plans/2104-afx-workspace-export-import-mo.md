# Plan: afx workspace export / import — move a workspace, its Tower records and its agents' conversations to another machine

**Specification**: [codev/specs/2104-afx-workspace-export-import-mo.md](../specs/2104-afx-workspace-export-import-mo.md)
(approved 2026-12-08; owner's rulings: trust T4 main-151, cutover L1 main-152, headless connect split to
#2108 main-153).

## Executive Summary

The spec's Approach 1: one archive, one import, and a copy marked until cutover. The work is built
bottom-up so every step stands on what the step before it delivered, and each step is one commit
that builds and passes the unit suite:

1. **State first.** A `global.db` migration adds the `workspace_imports` table and the
   `imported_from` columns, with the accessors every later step reads.
2. **Archive format.** A pure library writes and reads the archive (manifest, entries, checksums,
   extraction safety, the credential deny list), with no CLI or Tower involved.
3. **Export.** The command composes steps 1–2 with read-only row reads, per-session conversation
   selection and the trust booleans.
4. **Import.** The command and a Tower route do the validation, the never-overwrite claims, the
   writes, the rollback, the first messages and the immediate trust offer.
5. **Copy behaviour.** Labels, the cron hold and cutover come first. Then the edges that only make
   sense once copies exist: the send refusal, the resume warning, removal, and the deferred trust
   offer.
6. **The two machine-setup parts** (#2047 first-run screens, then #2102 sign-in). They are
   independent of 1–5, ordered so the sign-in gate can use the sign-in screen recognizer.
7. **The whole-move end-to-end scenario and docs** last.

**Migration version.** This plan writes the migration as version 24, the next free version today.
Another project (issue #2108, headless connect) and possibly a third (time reporting) may add a
`global.db` migration too. Whichever merges first takes 24, and this project **takes the next free
version at merge time**: it rebases its migration number, `GLOBAL_CURRENT_VERSION` and the
migration test's expectations onto whatever `main` holds when its PR merges.

**Archive library.** The spec rules out shelling out to a system `tar`. This plan adds
**`tar-stream` 3.x** as a direct dependency of `packages/codev`. It gives low-level pack and extract
with explicit per-entry headers (name, type, size, mode, linkname), which is exactly the per-entry
control the spec needs. Compression is `node:zlib` gzip. `tar-stream@2.2.0` is already in the
lockfile transitively; the direct dependency pins 3.x for `packages/codev` only, and the exact
version is the newest 3.x release at least two weeks old when Phase 2 starts.

**Review trial.** This is the third trial project: no per-phase code reviews, and the PR review as
usual. Each phase's tests are therefore its only check until the PR, so every acceptance criterion
below names its test.

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "copy_state_db", "title": "Copy state in global.db"},
    {"id": "archive_format", "title": "Workspace archive format library"},
    {"id": "export_command", "title": "afx workspace export"},
    {"id": "import_command", "title": "afx workspace import"},
    {"id": "copy_labels_cutover", "title": "Copy labels, cron hold and cutover"},
    {"id": "copy_edges", "title": "Send refusal, resume warning, removal and deferred trust offer"},
    {"id": "first_run_screens", "title": "First-run screen naming (#2047)"},
    {"id": "sign_in_gate", "title": "Sign-in before agents (#2102)"},
    {"id": "whole_move_e2e_docs", "title": "Whole-move scenario, Windows check and docs"}
  ]
}
```

## Phase Breakdown

All paths below are relative to the repository root. `agent-farm/` abbreviates
`packages/codev/src/agent-farm/`. Unit tests live in `agent-farm/__tests__/` and run under the
default vitest config (`pnpm --filter @cluesmith/codev test`, the porch `tests` check). End-to-end
tests are `*.e2e.test.ts` under `packages/codev/src/`; they run under `vitest.e2e.config.ts`, which
CI runs in `.github/workflows/test.yml`.

**Test isolation, for every phase.** No test touches the person's Tower, home directory or
accounts:
- Every function that reads a home directory, the Tower state directory or `global.db` takes those
  roots as parameters. Tests pass `mkdtemp` directories. Production passes `os.homedir()`,
  `AGENT_FARM_DIR` and `getGlobalDbPath()`.
- Database tests use a scratch database opened through the existing migration runner, as
  `spec-2093-migration-v23.test.ts` does.
- Tower-level tests use `__tests__/helpers/tower-test-utils.ts` `startTower`, which sets
  `CODEV_AGENT_FARM_DIR`, `AF_TEST_DB`, `SHELLPER_SOCKET_DIR` and turns the Site Manager off.
- Harness CLIs are stubs, through `CODEV_TOWER_HARNESS_PATH` (`servers/site-status.ts`).
- Fixtures hold no real conversation, account name or machine path: transcripts are generated with
  synthetic ids and paths under the test's scratch root.
- `vitest-setup.ts` already pins the whole run to a sandbox.

### Phase 1: Copy state in global.db

**Dependencies**: None

#### Objective

Add the state every later phase reads: the `workspace_imports` table and the `imported_from` columns.
Provide one place that answers "is this workspace a copy, and of what?"

#### Files to Create / Modify

- `agent-farm/db/schema.ts`: `WORKSPACE_IMPORTS_SCHEMA` (the spec's columns: `workspace_path` PK,
  `source`, `exported_at`, `imported_at`, `archive_sha256`, `conversation_folders`, `trust_offer`,
  `trust_answered_at`, `cutover_at`). It is embedded in `GLOBAL_SCHEMA`, and `imported_from TEXT` is
  added to the `architect` and `builders` definitions there, so a fresh install and an upgraded one
  converge.
- `agent-farm/db/migrations.ts`: migration v24 (renumbered at merge, see the Executive Summary), in
  one transaction: `CREATE TABLE` from the shared text, `ALTER TABLE architect ADD COLUMN
  imported_from TEXT`, `ALTER TABLE builders ADD COLUMN imported_from TEXT`, then the marker. Bumps
  `GLOBAL_CURRENT_VERSION`.
- `agent-farm/db/types.ts`: `DbWorkspaceImport`; `imported_from` on the architect and builder row
  types.
- `agent-farm/types.ts`: `importedFrom?: ImportedFrom` on `ArchitectState` and `Builder`.
- `packages/types/src/workspace-copy.ts` (new; exported from the package index): `ImportedFrom`
  `{towerId: string|null, towerSlug: string|null, hostname: string, exportedAt: string}` and
  `WorkspaceCopyOf` (the same shape, the spec's `copyOf`). They live in `codev-types` because the
  CLI, Tower and the dashboard all read them (#1189).
- `agent-farm/state.ts`:
  - `getWorkspaceImport(ws)`, `insertWorkspaceImport(db, row)` (used inside import's transaction),
    `setCutover(ws, at)`, `setTrustAnswered(ws, at)`;
    `workspaceCopyOf(ws): WorkspaceCopyOf | null`, null unless a row exists with `cutover_at` NULL.
  - **`setArchitect` and `setArchitectByName` change from `INSERT OR REPLACE` to
    `INSERT … ON CONFLICT(workspace_path, id) DO UPDATE`.** `OR REPLACE` deletes and re-inserts the
    row, so it would silently wipe `imported_from` on every session-id write. `upsertBuilder` already
    uses `ON CONFLICT DO UPDATE` and leaves unlisted columns alone. Reads map `imported_from` into
    `importedFrom`.
- `agent-farm/servers/workspace-removal.ts`: `purgeWorkspaceRecords` also deletes the workspace's
  `workspace_imports` row. Its `PurgeCounts` field goes in `lib/workspace-removal-contract.ts`.

#### Deliverables

- [ ] Migration, schema text, row types, shared types, accessors.
- [ ] `setArchitect`/`setArchitectByName` upsert that preserves `imported_from`.
- [ ] Purge covers `workspace_imports`.
- [ ] Tests.

#### Acceptance Criteria

- [ ] A fresh database and a v23 database migrated forward have identical `workspace_imports`,
  `architect` and `builders` shapes. *(`__tests__/spec-2104-migration.test.ts`, modelled on
  `spec-2093-migration-v23.test.ts`)*
- [ ] Writing an architect's session id (`setArchitectSessionId`, `setArchitect`) keeps its
  `imported_from`; updating a builder through `upsertBuilder` keeps its own.
  *(`__tests__/spec-2104-copy-state.test.ts`)*
- [ ] `workspaceCopyOf` returns null for no row and for a cut-over row, and the source otherwise.
  *(same file)*
- [ ] The removal purge deletes the `workspace_imports` row. *(extends `workspace-removal`'s existing
  purge test)*
- [ ] Build and unit suite pass.

#### Test Plan

Unit tests against scratch databases. The existing architect and builder state tests
(`state.test.ts`, `pir-832-migration.test.ts`, `bugfix-826-migration.test.ts`) must pass unchanged;
they prove the upsert keeps today's behaviour.

### Phase 2: Workspace archive format library

**Dependencies**: Phase 1 (for the shared `ImportedFrom` type only)

#### Objective

A library that writes and reads the spec's archive format and enforces every rule that does not
need the CLI, Tower or git:
- the manifest schema and format version;
- entries written with checksums over the bytes actually written;
- the validation pass that computes the real total, and refuses unsafe entries and checksum or size
  mismatches;
- the credential deny list;
- the `.jsonl` last-complete-line copy.

#### Files to Create / Modify

- `packages/codev/package.json`, `pnpm-lock.yaml`: add `tar-stream` 3.x (dependency) and its types
  (devDependency, if the package does not ship them).
- `agent-farm/lib/workspace-archive/manifest.ts` (new): the `Manifest` type (spec's fields including
  `trust`, `agents`, `excluded`, `checksums`, `uncompressedBytes`), `FORMAT = 'codev-workspace-export'`,
  `FORMAT_VERSION = 1`, and `parseManifest(json)`. The parser refuses unknown or missing fields and
  an unknown `formatVersion`, naming the Codev version that made the archive.
- `agent-farm/lib/workspace-archive/writer.ts` (new): `createArchiveWriter(outPath)`.
  - It opens the output with mode `0600` and exclusive create, and pipes tar-stream into gzip.
  - It offers `addFile(part, relPath, sourcePath, {jsonlTruncate})`, `addSymlink`, `addDir` and
    `addJson(name, value)`.
  - It hashes each entry's bytes as they are written, keeps the ordered per-part
    `(path, type, size, sha256)` list, and on `finish(manifestFields)` writes `manifest.json` last.
    The manifest is written last so its checksums and `uncompressedBytes` describe exactly what was
    written; the reader looks for it in any position.
- `agent-farm/lib/workspace-archive/reader.ts` (new): `validateArchive(path)` is the full streaming
  pass, writing nothing. It refuses:
  - an absolute name, a `..` segment, a name outside `manifest.json`, `rows.json`, `workspace/` or
    `conversations/claude/`;
  - a hard link, a character or block device, or a FIFO;
  - a symlink whose own name is under an earlier symlink's name;
  - a duplicate name;
  - a checksum mismatch, or a computed total that differs from `uncompressedBytes`.

  It returns the parsed manifest, `rows.json` and the computed total. `extractPart(path, part,
  destRoot, {exclusiveCreate})` is the write pass, used only after validation. It never follows a
  symlink when writing (it uses `lstat`, and entries are opened with `O_EXCL|O_NOFOLLOW` where the
  platform has it), and it creates symlinks as links.
- `agent-farm/lib/workspace-archive/exclusions.ts` (new):
  - `credentialFileRule(relPath, readHead)`, the spec's deny list: names and globs, plus the
    `.npmrc`/`.yarnrc.yml` token-key check, which reads the file's text;
  - `isEnvFile(relPath)`;
  - `DEPENDENCY_FOLDER_NAMES`, the spec's list (the "only when git ignores it" half is applied by
    export).
- `agent-farm/lib/workspace-archive/jsonl.ts` (new): `lastCompleteLineLength(path)`.

#### Deliverables

- [ ] Writer, reader/validator, manifest parser, exclusion rules, `.jsonl` truncation.
- [ ] The dependency declared and locked.
- [ ] Tests, including crafted archives built with tar-stream directly.

#### Acceptance Criteria

- [ ] A round trip (write then validate then extract) reproduces files, symlinks as links, modes,
  and an exact manifest. *(`__tests__/spec-2104-archive.test.ts`)*
- [ ] Each crafted archive is refused before any write, naming the entry, one test per case:
  - an absolute name; a `..` name; a name outside the four roots;
  - a hard link; a device; a FIFO;
  - an entry through an earlier symlink;
  - a duplicate;
  - a bad checksum; a `uncompressedBytes` mismatch;
  - an unknown `formatVersion`; an unknown manifest field.

  *(same file)* (spec I2, I6's computed total)
- [ ] Checksums are over the written bytes: a source file changed between stat and write still
  yields an archive that validates. *(same file)* (spec X7, Design detail)
- [ ] A `.jsonl` with a partial last line is written up to its last newline. *(same file)* (X7)
- [ ] Every deny-list pattern matches its spec example, and a near miss does not:
  - `key.pub` is kept and `id_ed25519` is excluded;
  - `.npmrc` with `registry=` only is kept, and with `_authToken=` is excluded.

  *(`__tests__/spec-2104-exclusions.test.ts`)*
- [ ] The output file is created `0600` and refuses to overwrite an existing file. *(archive test)*
- [ ] Build and unit suite pass.

#### Test Plan

Pure unit tests on `mkdtemp` trees. The crafted archives are built in the test with tar-stream's
`pack()`, so each unsafe shape is exact.

### Phase 3: afx workspace export

**Dependencies**: Phases 1, 2

#### Objective

`afx workspace export [workspace] [--output <file>] [--include-env] [--exclude <pattern>]…` per spec
X1–X8. It reads, never writes, `global.db`, the workspace and the harness's homes.

#### Files to Create / Modify

- `agent-farm/cli.ts`: register `workspace export` in the `workspaceCmd` group, in the existing
  pattern (`cli.ts:96-250`).
- `agent-farm/commands/workspace-export.ts` (new):
  - **Resolve the workspace.** A path or an address name; omitted, the workspace containing the
    current directory. It uses the same lookup as `afx workspace remove`, against a **read-only**
    `openDatabase(getGlobalDbPath(), { readonly: true })`: never `getGlobalDb()`, which migrates on
    open.
  - **Refusals (X3)**, each with its own message and test:
    - the workspace path is, or holds, the home directory, the state directory, `~/.claude`,
      `~/.codex`, `~/.config` or `~/.ssh`;
    - git remotes or `http.extraheader` carry credentials, read with `git config --get-regexp`
      through the read-only runner `runGit` that `workspace-remove.ts` exports;
    - the folder is not the top of a repository;
    - a known path's realpath differs from the path Tower stores;
    - `workspaceCopyOf` is not null;
    - the platform is Windows (`isWindows()`), refused first.
  - **Rows (X4).** One read transaction over the four tables, with runtime columns dropped. It
    applies C8: a sibling architect on a session-capable harness whose transcript is not carried is
    left out and named. It also reads the held-mail count.
  - **Workspace walk (X2).** It walks with `lstat`, never following links.
    - A dependency-folder name is excluded only when `git check-ignore -q` says git ignores it,
      batched with `--stdin` and run per repository (main and each worktree).
    - The deny list and `.env*` apply, unless `--include-env`. `--exclude` patterns are matched
      gitignore-style.
    - It skips the output file and special files, and keeps symlinks as links.
  - **Conversations (X5).** It applies the spec's per-session rule using `encodeClaudeProjectDir`
    (`agent-farm/utils/claude-session-discovery.ts`), with the projects root passed in. Each
    transcript's `cwd` values are read line by line.
  - **Trust (F2).** It reads only `projects[<path>].hasTrustDialogAccepted` for known paths from
    `<home>/.claude.json`, read as JSON with no other key copied into memory beyond that lookup. A
    missing, unreadable or malformed file records nothing, and the output says so.
  - **Source and manifest.** The source comes from `readCloudConfig()` (`tower_id` and `tower_name`
    only, and only when not deregistered) plus `os.hostname()`. Harness versions come from
    `claude --version`, which is optional: null on failure.
  - **Output.** The per-agent lines, excluded items, held-mail count and a sensitivity note.
- `agent-farm/utils/claude-session-discovery.ts`: export the encoding and a projects-root function
  that takes a home directory, if the current exports do not already allow an explicit home.
  Resume's behaviour is unchanged.

#### Deliverables

- [ ] The command, its refusals, selection and output.
- [ ] Tests X1–X8 and the trust read.

#### Acceptance Criteria

- [ ] X1 resolution and output file; X2 each exclusion (including a tracked `build/` that is kept, a
  symlink out of the workspace kept as a link, a FIFO skipped and named); X3 one test per refusal;
  X4 exact columns, and that no other table is serialized; X5 the per-session rule; X6 read-only;
  X7 a running workspace; X8 the canaries. All in `__tests__/spec-2104-export.test.ts`. X5's cases:
  - the `/x/ws` vs `/x/ws-other` prefix pair;
  - the `/x/a.b` vs `/x/a-b` same-name collision;
  - a transcript with no `cwd`;
  - a hashed (over-200-character) name;
  - `memory/` kept only when the folder is unambiguous.
- [ ] X6 proof: a row dump of every table, and a listing with mtimes of the workspace, before and
  after export, are identical except for the output file. The database is opened read-only, which
  is also asserted by attempting a write through the same handle.
- [ ] X8 proof: canaries planted in:
  - scratch `cloud-config.json` (`api_key`), `local-key`, `machine-id`, `ide-connection-token`;
  - `<home>/.claude/.credentials.json`, every key of `<home>/.claude.json` except the trust boolean,
    and `<home>/.codex/auth.json`;
  - the workspace's `.env` and `.env.local`, and one file per deny-list pattern;
  - a git-ignored `node_modules` file;
  - a `cron_tasks.last_output` row.

  After export, a byte scan of the decompressed archive finds none of them. With `--include-env` it
  finds the two `.env` canaries and nothing else.
- [ ] C8 at export: a session-capable sibling with no carried transcript is absent from `rows.json`
  and named in the output. `main` in the same case is present with `session_id` NULL.
- [ ] F2 export: only the boolean leaves `~/.claude.json` (the canary test covers it); an absent file
  records nothing and says so.
- [ ] A stopped workspace with no builder rows says so.
- [ ] Build and unit suite pass.

#### Test Plan

Unit and integration tests that build a scratch git workspace with `git init`, a worktree and
`.af-cron/`. They use a scratch state directory with a scratch database, and a scratch home with
synthetic transcripts. The command's function is called directly with injected roots; one test runs
the built CLI under `vitest.cli.config.ts` for argument parsing. Git runs with
`GIT_CONFIG_GLOBAL=/dev/null`, so the person's git config is never read.

### Phase 4: afx workspace import

**Dependencies**: Phases 1, 2, 3 (tests import real archives made by Phase 3's export)

#### Objective

`afx workspace import <archive> [--dry-run]` per spec I1–I7 and C8. It also queues the first
messages (C3) and makes the immediate trust offer (F2).

#### Files to Create / Modify

- `agent-farm/cli.ts`: register `workspace import`.
- `agent-farm/lib/workspace-import-contract.ts` (new), modelled on `workspace-removal-contract.ts`:
  `IMPORT_RECORDS_ROUTE = '/api/workspaces/import-records'`, the request (validated rows, manifest
  source, archive sha, conversation folders created, trust offer, first messages) and the response
  (ok, or refusal codes naming each item).
- `agent-farm/commands/workspace-import.ts` (new):
  1. Refuse on Windows; refuse when Tower is not running ("import needs Tower", as remove does).
  2. `validateArchive` (Phase 2); **row validation** (spec's Row validation: exact columns, types,
     sizes, single `workspace_path`, enums from the schema CHECKs, agent-name grammar, address-name
     rules, `session_id` UUID shape, `worktree` containment, `spawned_by_architect` reference,
     uniqueness, session-id/transcript consistency with C8); **trust-list validation** (F2); a
     platform-family check of the path (I3); and a disk-space check on the computed total, using
     `fs.statfs` on the nearest existing ancestor (I6).
  3. **Never-overwrite checks** (I4). The command reports every refusal it can see. The path and the
     conversation folders are checked locally; rows and the address name are checked by asking
     Tower's route with `dryRun: true`. `--dry-run` stops here and prints everything.
  4. **Writes, in order.**
     - Create missing parents; refuse with the reason if not permitted.
     - Claim the workspace path with a non-recursive `mkdir` (exclusive) and extract `workspace/`
       into it.
     - Claim each conversation folder with an exclusive `mkdir` and extract into it.
     - Post the rows to the route (one transaction, re-checking inside it).

     On any failure after the first claim, it removes exactly the folders it claimed, deepest first,
     and exits non-zero naming anything it could not remove.
  5. **Trust offer** (F2, immediate). Only when stdin and stdout are TTYs and `<home>/.claude.json`
     exists. It shows per-path MCP servers (from `.mcp.json`) and hook events with their commands
     (from `.claude/settings.json` and `.claude/settings.local.json`), read from the imported files.
     The question defaults to No. On yes it does the atomic single-key write (temporary file plus
     rename, keeping the mode) and reads the value back. The answer is recorded through the route,
     so `trust_answered_at` is set. Otherwise the offer stays pending in the import record.
  6. **Output** (I7). What was written, what was not carried, the source, harness versions side by
     side, the trust outcome, the sign-in command if the harness check says signed out, and the next
     steps.
- `agent-farm/servers/workspace-import.ts` (new) and `agent-farm/servers/tower-routes.ts`
  (registration beside `REMOVE_RECORDS_ROUTE`): `handleImportRecords`.
  - It runs one `db.transaction`: refuse on any existing row for the path in the five tables;
    address-name rule check (`utils/workspace-address.ts`); insert `known_workspaces`, `architect`
    (runtime columns reset, `imported_from` set), `builders` (same), `cron_tasks` (`task_name`,
    `enabled`, `id` by `getTaskId`) and `workspace_imports`.
  - In the same transaction it enqueues the first message per imported architect, through the
    mailbox repository (`db/mailbox.ts`, reason `no-live-pty`), with the spec's C3 text.
  - Rows are inserted with explicit SQL here, not through `registerKnownWorkspace` (which skips
    worktrees and only updates timestamps) or `upsertBuilder` (which derives the workspace from the
    worktree). The route validates again what it is given; it never trusts the CLI's validation.
  - It also exposes `POST …/import-records` with `answerTrust: {at}`, to record the offer's answer.
- `agent-farm/lib/claude-trust.ts` (new): `readTrustFlags(home, paths)` (shared with Phase 3),
  `writeTrustFlags(home, paths)` (atomic, single key, read-back), and `trustOfferListing(paths)`
  (MCP servers and hooks per path).

#### Deliverables

- [ ] Command, contract, route, trust helpers.
- [ ] Tests I1–I7, C3 queueing, C8, and F2's import-time behaviour.

#### Acceptance Criteria

- [ ] I1: refused on Windows and without Tower. I2: crafted archives (from Phase 2's builders) are
  refused with nothing written. I2a: one crafted `rows.json` per Row-validation rule is refused,
  and a `session_id` with no carried transcript is nulled for `main` and left out for a
  session-capable sibling (C8). *(`__tests__/spec-2104-import.test.ts`)*
- [ ] I3: a missing parent is created; an unwritable parent refuses with the path and reason; a
  Windows `workspacePath` is refused. *(same file)*
- [ ] I4, one test per item, each refused and naming the item:
  - something at the path, an empty folder included;
  - an existing row in each of the five tables;
  - an explicit address name taken (a basename shared with another workspace is accepted);
  - an existing conversation folder for a builder worktree.

  `--dry-run` lists every item and writes nothing. Two concurrent imports of one archive: exactly
  one succeeds, and the other refuses at the path claim. *(same file)*
- [ ] I5: after success the folder, the conversation files, the rows (with `imported_from` and reset
  runtime columns), the `workspace_imports` row and one held mailbox row per architect exist. The
  rows appear only after the files (asserted by failing the route on purpose and finding no rows).
  *(same file, plus a route-level test in `__tests__/spec-2104-import-route.test.ts`)*
- [ ] I6: computed size against free space, with a stubbed `statfs` returning too little. An
  injected route failure after extraction removes exactly the claimed folders, and a pre-existing
  sibling folder under the same parent survives. *(import test)*
- [ ] I7: the output names the sign-in command when the stub harness reports signed out. *(import
  test)*
- [ ] F2 import:
  - The offer appears only on a pseudo-terminal (driven with `node-pty`, already a dependency) and
    lists an `.mcp.json` server and a hook command.
  - "no" leaves `.claude.json` byte-identical; "yes" changes only those keys.
  - A malformed `.claude.json` is not written.
  - Off a terminal there is no offer, and `trust_offer` stays pending with `trust_answered_at` NULL.
  - A trust list naming a path outside the archive's known paths refuses the import.

  *(`__tests__/spec-2104-trust.test.ts`)*
- [ ] Build and unit suite pass.

#### Test Plan

Archives are produced by Phase 3's export over scratch workspaces. Rows go through a scratch Tower
(`startTower`) for the route tests; the command's logic is tested with an injected route client
elsewhere. The pseudo-terminal tests use `node-pty`, as other PTY tests in the suite do.

### Phase 5: Copy labels, cron hold and cutover

**Dependencies**: Phase 1 (state), Phase 4 (realistic copies in tests)

#### Objective

C1 (every label), C2 (the cron hold) and C6 (cutover, per the owner's L1 ruling).

#### Files to Create / Modify

- **Labels (C1)**:
  - `agent-farm/servers/tower-address-book.ts` and `packages/types/src/api.ts`: `copyOf` on
    `AddressBookWorkspace`, which `afx workspace list --json` prints.
  - `agent-farm/commands/workspace-list.ts`: the text label.
  - `agent-farm/servers/tower-routes.ts`: `handleListWorkspaces` (`GET /api/workspaces`) adds
    `copyOf`, and the dashboard state builder (around `tower-routes.ts:4156`) adds `copyOf` to
    `DashboardState`.
  - `agent-farm/commands/status.ts`: the header line.
  - `agent-farm/commands/start.ts`: the banner.
  - `apps/web/src/components/App.tsx`: the `copy of <tower> · not cut over` label beside the
    workspace title.

  `<tower>` is rendered by one shared formatter in `packages/types/src/workspace-copy.ts`, so the
  CLI and the page cannot word it differently.
- **Cron hold (C2)**:
  - `agent-farm/servers/tower-cron.ts`: `tick()` and `runStartupTasks()` skip tasks of a workspace
    whose `workspaceCopyOf` is not null, through an injected `isCopy` in `CronDeps` so it can be
    tested. `getAllTasks()` / `handleCronList` mark them `held: 'copy until cutover'`.
  - `agent-farm/commands/cron.ts`: prints the held marker.
  - Manual `afx cron run <task>` remains the person's explicit action, and is not part of "fire".
- **Cutover (C6)**:
  - `agent-farm/cli.ts`: register `workspace cutover [workspace] [--yes]`.
  - `agent-farm/commands/workspace-cutover.ts` (new): refuse on Windows, a non-copy, or an
    already-cut-over workspace; the prompt (TTY) or `--yes`; call the route.
  - `agent-farm/servers/workspace-import.ts`: `POST /api/workspaces/cutover`. In one transaction it
    sets `cutover_at` and enqueues one message per architect of the workspace (C6 text).
  - The command then prints the `afx workspace stop` command to run from `<path>` on the original's
    machine. Nothing is sent to any other Tower.

#### Deliverables

- [ ] Labels on every surface, the cron hold, and the cutover command and route.
- [ ] Unit tests, plus a Playwright check of the dashboard label.

#### Acceptance Criteria

- [ ] C1: each surface shows the label for a copy and not for a local or cut-over workspace:
  - `workspace list` (text and `--json` `copyOf`);
  - `afx status`;
  - `afx workspace start`;
  - `GET /api/workspaces`;
  - `DashboardState`.

  *(`__tests__/spec-2104-copy-labels.test.ts`)*
- [ ] C1 dashboard: the label renders in the workspace header, verified with Playwright against a
  scratch Tower holding a copy (`agent-farm/__tests__/e2e/spec-2104-copy-label.test.ts`, run under
  `playwright.config.ts`, which `dashboard-e2e.yml` runs). It is checked at desktop width and at
  360 px without horizontal scroll.
- [ ] C2: with a fake clock, a copy's task is not run by `tick()` nor by the startup run; a cut-over
  workspace's task is run; the listing shows `held: copy until cutover`. The `known_workspaces` and
  `workspace_imports` rows land in one transaction (asserted in Phase 4's route test).
  *(`__tests__/spec-2104-cron-hold.test.ts`)*
- [ ] C6: each refusal; the prompt (pseudo-terminal) and `--yes`; no `--yes` off a terminal refuses;
  after cutover the label clears and `tick()` runs the task; one queued message per architect; the
  printed command; and no outbound request leaves the Tower (the peer sender is stubbed and asserted
  uncalled). *(`__tests__/spec-2104-cutover.test.ts`)*
- [ ] Build and unit suite pass.

#### Test Plan

Unit tests against scratch databases and a scratch Tower; the cron scheduler is driven with a fake
clock through `CronDeps`; one Playwright test for the page.

### Phase 6: Send refusal, resume warning, removal and deferred trust offer

**Dependencies**: Phases 1, 4, 5

#### Objective

C5, C4, C7, and F2's deferred offer at `afx workspace start`.

#### Files to Create / Modify

- **C5**: `agent-farm/servers/tower-routes.ts` `handleSend`, in the `NOT_FOUND` →
  `resolveAgentInRegistry` branch (`tower-routes.ts:2958-2985`). When the target is a builder whose
  row has `imported_from` and whose workspace is a copy, it answers `409 { error: 'STOPPED_IMPORTED',
  message }` with the spec's text instead of `holdAndRespond`.
  `agent-farm/commands/send.ts` prints the message and exits non-zero. All other branches are
  unchanged.
- **C4**: `agent-farm/commands/spawn.ts`, on the `--resume` path before `discoverResumeSession`: when
  the builder row has `imported_from` and the workspace is a copy, it prints the warning naming the
  source Tower, then continues.
- **C7**:
  - `agent-farm/commands/workspace-remove.ts`: when the target has a `workspace_imports` row, the
    report lists its `conversation_folders`. If it is a copy, the folders are deleted with the same
    link-safe deletion (`removeWorktreeDirectory`'s checks) after the tree. If it is cut over, they
    are listed as kept.
  - `lib/workspace-removal-contract.ts`: `WorkspaceRemovalCheck` gains `importRecord`
    (`{copy: boolean, conversationFolders: string[]}`).
- **F2 deferred**:
  - `agent-farm/commands/start.ts`: after activation, if the workspace has a pending `trust_offer`
    and stdin and stdout are TTYs, it makes the offer once through `lib/claude-trust.ts`, reading
    the MCP and hook listing from the workspace's files now, and records the answer through the
    route. Off a terminal it prints that the offer is pending.
  - Tower's own starts (reconcile, activation from the dashboard) never call this code: it lives
    only in the CLI command.

#### Deliverables

- [ ] The send refusal, the resume warning, the removal extension and the deferred offer.
- [ ] Tests.

#### Acceptance Criteria

- [ ] C5: a send to a stopped imported builder of a copy is refused with the text and exit code;
  after cutover the same send is held as today (`no-live-pty`); a local stopped builder is held as
  today. *(`__tests__/spec-2104-send-refusal.test.ts`)*
- [ ] C4: the warning appears on `--resume` of an imported builder in a copy, and not after cutover
  or for a local builder. *(`__tests__/spec-2104-resume-warning.test.ts`)*
- [ ] C7: removing a copy deletes exactly the recorded folders, and leaves a sibling conversation
  folder alone; removing a cut-over workspace keeps them and lists them; the import row is purged in
  both cases. *(`__tests__/spec-2104-remove-copy.test.ts`)*
- [ ] F2 deferred:
  - The offer is made once by `afx workspace start` on a pseudo-terminal, and its listing shows a
    hook added to the workspace after import.
  - A second start does not offer again.
  - A start off a terminal leaves it pending.
  - Tower activating the workspace on its own (route call without the CLI) never offers.

  *(`__tests__/spec-2104-trust.test.ts`)*
- [ ] Build and unit suite pass.

#### Test Plan

Route-level tests on a scratch Tower; the CLI functions driven directly and through a
pseudo-terminal for the prompts.

### Phase 7: First-run screen naming (#2047)

**Dependencies**: None among this plan's phases (it touches the screen classifier and status
surfaces only); placed here so Phase 8 can reuse its sign-in recognizer.

#### Objective

Spec F1: for Claude Code, positively identify the folder-trust question, the onboarding and theme
screens, the bypass-permissions warning and the sign-in screen, and name them on every surface. An
unrecognised screen, and Codex and OpenCode screens, keep today's wording.

#### Files to Create / Modify

- `agent-farm/servers/first-run-screens.ts` (new): `recognizeFirstRunScreen(harness, screenText):
  FirstRunScreen | null`, with
  `FirstRunScreen = 'folder-trust' | 'onboarding' | 'bypass-permissions-warning' | 'sign-in'`. Each
  recognizer requires more than one distinctive line of its screen, so a transcript that merely
  quotes a phrase does not match. It also exports the words `waiting for your answer in its
  terminal: <what>` and `waiting for you to sign in`.
- `agent-farm/__tests__/fixtures/first-run/` (new): synthetic recorded screens per Claude Code first
  run screen, made from the existing `site-manager-readiness/claude-trust.not-ready.txt` and
  `claude-firstrun.not-ready.txt` shapes with the paths replaced by scratch ones. Plus negatives: an
  idle composer, and a transcript that quotes the trust question's text.
- `agent-farm/servers/site-manager.ts`: the readiness reading's `not-ready` carries the recognised
  screen, and `notReadyReason` uses the named words when one is recognised. `afx manager status`,
  `afx site` and `GET /api/site` (via `servers/site-status.ts`) inherit the reason string.
- `agent-farm/servers/site-manager-presence.ts`: `siteManagerHoldNote` uses the named words.
- `agent-farm/db/types.ts` `MailboxGateDetail` and `packages/sdk/src/hold-verdict.ts`: new details
  `first-run:folder-trust`, `first-run:onboarding`, `first-run:bypass-permissions-warning` and
  `sign-in`. They are on the self-clearing side of `isUnverifiableVerdict`: they clear when the
  person answers, and they are not classifier defects. `formatVerdict` renders them as the named
  words.
- `agent-farm/servers/gate-profiles.ts` / `servers/render-gate.ts`: when the Claude Code gate verdict
  is busy, the recognizer runs on the same screen. A recognised screen sets the detail, so mail held
  for an architect or builder at that screen names it.
- `agent-farm/commands/status.ts`: an architect or builder whose latest hold detail or readiness
  names a first-run screen shows the words.
- `apps/web/src/pane/SiteManagerPane.tsx`: the header shows the named words and the way to answer
  (its pane) in place of a bare "Not ready".

#### Deliverables

- [ ] Recognizers, fixtures, the wording on every surface, and the new gate details.
- [ ] Unit tests, plus a Playwright check at 360 px.

#### Acceptance Criteria

- [ ] Each fixture is recognised as its screen; the negatives are not. *(`__tests__/spec-2104-first-run-screens.test.ts`)*
- [ ] Each surface carries the words for a recognised screen and today's wording for an
  unrecognised one: `afx manager status`, `afx site`, `GET /api/site`, `afx status`, and the mail
  hold detail (formatted by `formatVerdict`). *(same file, plus the existing site-manager tests
  updated where their expected text changes)*
- [ ] The Site Manager pane at 360 px shows the full instruction without truncation, verified with
  Playwright (`agent-farm/__tests__/e2e/site-manager-page.ts`, extended, under
  `playwright.site-manager.config.ts`).
- [ ] `isUnverifiableVerdict` is false for the new details (`packages/sdk` hold-verdict tests).
- [ ] Build and unit suite pass.

#### Test Plan

Fixture-driven unit tests for the recognizer and each formatter; one Playwright page check.

### Phase 8: Sign-in before agents (#2102)

**Dependencies**: Phase 7 (the sign-in screen recognizer, for S2's restart)

#### Objective

Spec S1–S3: Tower does not start the Site Manager or an architect whose harness reports signed out.
It starts them, and restarts any agent of that harness sitting at the sign-in screen, when the
sign-in appears. `afx spawn` refuses when the builder's harness is signed out.

#### Files to Create / Modify

- `agent-farm/servers/sign-in-gate.ts` (new): `SignInGate`.
  - `mayStart(harnessName)` returns `'yes' | 'no' | 'unknown'`, from the refresher's snapshot. If the
    harness is not checked yet, it awaits one check. Only an explicit `signedIn: false` is `'no'`.
  - `holdBack(key, harnessName, start)` keeps held-back starts in memory.
  - While any start is held, it asks the refresher to re-check that harness every 30 s. On a
    transition to signed in, it runs the held starts and, for each live terminal of that harness
    whose screen the Phase 7 recognizer reads as `sign-in`, restarts the agent.
- `agent-farm/servers/site-status.ts` `HarnessRefresher`: `refreshHarness(name)`, plus a way to
  subscribe to result changes (the gate's trigger). Existing 10-minute behaviour is unchanged.
- Start sites that consult the gate:
  - `agent-farm/servers/tower-instances.ts`: `launchInstance` for `main`, the sibling respawn, and
    `addArchitect`;
  - `agent-farm/servers/tower-utils.ts`: the crash relaunch (#2066);
  - `agent-farm/servers/site-manager.ts`: Site Manager start.

  The harness name is resolved as Tower resolves it for that agent:
  - architects: configured `shell.architectHarness`, else `detectHarnessFromCommand` (`utils/harness.ts`);
  - Site Manager: `resolveSiteManagerShell(...).harnessName`.
- Surfaces:
  - `afx workspace start` output (the activation response gains `held: [{agent, harness, command}]`);
  - `afx status`;
  - `afx manager status`, `afx site` and `GET /api/site` (Site Manager state `not signed in`, with
    the command).

  The commands are `claude auth login` and `codex login`.
- `agent-farm/commands/spawn.ts`: before dispatch, near the retired-harness check (`spawn.ts:965`),
  it runs `checkHarness` (`lib/harness-checks.ts`) for the builder's harness name and refuses on
  `signedIn: false` with the command.
- Restart memory: held starts are not persisted. After a Tower restart the Site Manager is checked
  again at boot, and `afx workspace start` output says a held workspace needs starting again.

#### Deliverables

- [ ] The gate, its refresher hooks, the start-site checks, the surfaces and the spawn refusal.
- [ ] Tests with stub harness CLIs.

#### Acceptance Criteria

- [ ] S1: with a stub `claude` reporting `loggedIn: false`, the Site Manager and an architect are not
  started, and each surface shows `not signed in` with `claude auth login`. With the check unknown
  (stub absent, or OpenCode), they start as today. *(`__tests__/spec-2104-sign-in-gate.test.ts`)*
- [ ] S2: flipping the stub to signed in starts every held-back agent within 60 s, with a fake timer
  for the 30 s re-check. A terminal whose screen fixture reads as `sign-in` is restarted. After a
  simulated restart nothing is started without a new `afx workspace start`. *(same file)*
- [ ] S3: `afx spawn` refuses with the command when the builder harness stub reports signed out.
  *(same file)*
- [ ] Existing Tower lifecycle tests pass unchanged. Under tests the checks are disabled or unknown
  unless `CODEV_TOWER_HARNESS_PATH` is set, so the gate answers `'unknown'` and starts as before.
- [ ] Build and unit suite pass.

#### Test Plan

Unit tests with fake timers and stub harness CLIs on a scratch Tower; the refresher is driven
directly.

### Phase 9: Whole-move scenario, Windows check and docs

**Dependencies**: Phases 1–6 (the scenario uses export, import, start and cutover), Phase 8 (stubs
report signed in)

#### Objective

Spec E1 (E2E-1) and E2. Docs updated for the new commands.

#### Files to Create / Modify

- `packages/codev/src/agent-farm/__tests__/spec-2104-workspace-move.e2e.test.ts` (new). It runs
  under `vitest.e2e.config.ts` (CI: `test.yml`) and follows the spec's E2E-1. There are two scratch
  environments, each with its own state directory, home, Tower port and stub harness CLIs; the
  `claude` stub records its arguments. The workspace path is a random directory under a root shared
  by A and B, outside the OS temp directory's test-artifact rule (`tower-utils.ts:107-116`,
  `tower-instances.ts:246-248`), and real-pathed. Steps:
  1. export from A;
  2. remove the folder;
  3. import into B (with `--dry-run` first);
  4. start B's workspace and assert the `claude` stub was launched with `--resume <session_id>`, the
     row's `session_id` is unchanged, the first message is queued, the cron task is held, and
     `copyOf` is present;
  5. the C5 send refusal;
  6. `cutover --yes`, after which the label clears and the cron task is released.
- Windows refusals: covered by each command's unit tests through `isWindows()`'s test override. The
  PR dispatches the Windows workflow (`gh workflow run windows.yml --ref builder/spir-2104 -f
  purpose='spec 2104: export/import refuse on Windows; sign-in gate in Tower lifecycle' -f
  suites=true`) and links the run, as CLAUDE.md requires for Tower-lifecycle changes.
- Docs:
  - `codev/resources/commands/agent-farm.md` and `codev-skeleton/resources/commands/agent-farm.md`:
    `workspace export`, `import`, `cutover`; `afx spawn`'s sign-in refusal; `afx send`'s refusal
    for a stopped imported builder.
  - `codev/resources/commands/overview.md` and its skeleton twin: one line each.
  - `.claude/skills/afx/SKILL.md`, `codev-skeleton/.claude/skills/afx/SKILL.md` and
    `codev-skeleton/.codex/skills/afx/SKILL.md`: the three commands and their flags.
  - `codev/resources/arch.md`: `workspace_imports` and copy state under the state section.
  - `CHANGELOG.md`: an entry.

  `codev-skeleton/roles/site-manager.md` mentions `afx workspace remove`; it is checked, and edited
  only if the removal behaviour it describes changed (C7 does not change what it says).

#### Deliverables

- [ ] The E2E-1 test, the Windows workflow dispatch, and the docs in both trees.

#### Acceptance Criteria

- [ ] E1: E2E-1 passes locally and in CI's e2e job.
- [ ] E2: each of export, import and cutover refuses at once on (overridden) Windows with the message
  (unit tests from Phases 3–5); the Windows workflow run is linked in the PR.
- [ ] Docs in both trees describe the commands as built; a repository-wide grep for
  `workspace export|workspace import|workspace cutover` finds every doc listed above.
- [ ] Build, unit suite and e2e suite pass.

#### Test Plan

The e2e scenario; the docs reviewed against the commands' `--help` output.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| Another project takes migration v24 first | High | Low | Renumber at merge (Executive Summary); the migration is one self-contained block plus its test. |
| `INSERT OR REPLACE` elsewhere drops `imported_from` | Medium | Medium | Phase 1 converts `setArchitect`/`setArchitectByName` and tests that session-id writes keep it; a grep for `INSERT OR REPLACE INTO (architect|builders)` is part of Phase 1. |
| tar-stream's extraction does not itself guard paths | Certain (by design) | High | The reader never lets tar-stream write: it streams entries, validates every header itself, and writes with `lstat`/exclusive create (Phase 2), with crafted-archive tests. |
| The sign-in gate holds an agent on a wrong "signed out" | Low | Medium | Only explicit `signedIn: false` holds; unknown starts as today; tests run with checks disabled by default. |
| The first-run recognizer misfires on a transcript quoting the dialog | Medium | Low | Multi-line signatures and a negative fixture quoting the text (Phase 7). |
| PTY-driven prompt tests are flaky | Medium | Low | One prompt per test, a fixed terminal size, and waiting on output text, not on time. |
| Phase sizes: Phases 4 and 5 are the largest | Medium | Medium | Each is one cohesive unit; if one grows past a reviewable commit, it splits along its file list (command vs route) without changing the phase order. |
| Builds of the dashboard (`apps/web`) change with the label and pane | Low | Low | `pnpm build` in Phase 5/7 builds the web app as today; Playwright checks the rendered result. |

## Documentation Updates

Phase 9:
- `codev/resources/commands/agent-farm.md` and `overview.md`, with their `codev-skeleton/` twins;
- the afx skill in `.claude/skills/`, `codev-skeleton/.claude/skills/` and `codev-skeleton/.codex/skills/`;
- `codev/resources/arch.md`, for the new state;
- `CHANGELOG.md`.

The hot-tier `arch-critical.md` / `lessons-critical.md` are considered at the Review phase through
the `update-arch-docs` skill, not here.
