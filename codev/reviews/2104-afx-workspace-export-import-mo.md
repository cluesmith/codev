# Review: afx workspace export / import — move a workspace, its Tower records and its agents' conversations to another machine

## Summary

`afx workspace export`, `afx workspace import` and `afx workspace cutover` move one workspace, its
Tower rows and its agents' Claude Code conversations to another machine at the same absolute path.
An imported architect resumes its conversation on `afx workspace start`, and imported builders
resume with `afx spawn <issue> --resume`. The import stays a labelled **copy**, with its cron
tasks held and its stopped builders refusing mail, until the person declares the cutover on it.
The same project added two things Tower needed for agents on a fresh machine: it names Claude
Code's first-run screens on every surface (#2047), and it holds agents back while their harness
is signed out (#2102). Twelve plan phases, each one commit (plus the additions the architect
asked for after trials on a scratch target), one merge of `main` for the Machine Manager rename
(#2126), and a round of Windows fixes found by the branch's Windows run during review.

## Spec Compliance

Export
- [x] X1 `afx workspace export [workspace] [--output] [--include-env] [--exclude]…` (Phase 4)
- [x] X2 Archive contents, exclusions and their reporting (Phases 2, 3, 4). Since the architect's
  rulings, `.env*` and credential-named files that git tracks travel. The deny-list applies to
  untracked files only. A `.env*` link travels as a link, and export says whether it will dangle.
- [x] X3 Refusals before writing anything: protected directories, a copy not cut over, links,
  repository top, git-config credentials (Phase 4)
- [x] X4 `rows.json` from the four tables, runtime columns dropped, `EXPORT_COLUMNS` the one list
  (Phases 3, 4)
- [x] X5 Conversations chosen per session by recorded `cwd`, failing closed. Since C3, a transcript
  naming several cwds travels when every one is a known path or lies inside the workspace
  (Phases 3, 6)
- [x] X6 Changes nothing on the source: `global.db` opened read-only, never migrated, read back to
  schema v17 (Phases 3, 4, and C4)
- [x] X7 Works on a running workspace. A transcript travels up to the length its `cwd` was checked
  at (Phase 4)
- [x] X8 Secret canaries in every "never" source, checked in the archive, `rows.json` and
  `manifest.json` (Phase 4)

Import
- [x] I1 `afx workspace import <archive> [--dry-run]` needs a running Tower and names it: port and
  where the port came from, and the state directory from Tower's own answer (A2) (Phase 6)
- [x] I2 / I2a Archive, entry and row validation before anything is written. One descriptor for
  both passes, and extraction validates again (Phases 2, 5, 6)
- [x] I3 Same absolute path; a Windows or symlinked path is refused (Phases 5, 6)
- [x] I3a Never under home dot-folders, Tower's state directory, `~/Library` or `~/AppData`
  (added at the architect's request, after Phase 6)
- [x] I4 Never overwrites: folders claimed by exclusive create, rows refused if present (Phases 5, 6)
- [x] I5 Conversation files land before rows; rows, import record and first messages are written
  in one transaction (Phases 5, 6)
- [x] I6 Uncompressed total computed from the entries and checked against free space on each
  destination (Phases 2, 6)
- [x] I7 Report: what was written, what was not carried, the source, predicted first-run screens,
  next steps naming each builder's own `afx spawn <issue> --resume` (Phases 6, 12)

Copy until cutover
- [x] C1 Copy label on `afx workspace list`, `afx status`, `afx workspace start`, Tower's workspace
  APIs and the dashboard (Phase 7)
- [x] C2 A copy's cron tasks, `@startup` included, are held. A copy state that cannot be read holds
  them too. At cutover each enabled `@startup` task runs once (Phase 7, plus the architect's ruling
  after Phase 8)
- [x] C3 Each imported architect's first message, with and without a carried conversation (Phase 5)
- [x] C4 Builders arrive registered and stopped. `afx spawn --resume` of one warns while the
  workspace is a copy (Phase 8)
- [x] C5 `STOPPED_IMPORTED` for a send to a stopped imported builder of a copy (Phase 8)
- [x] C6 `afx workspace cutover` on the copy, never touching the original. Tower's import and
  cutover routes refuse requests that come through the tunnel (Phase 7)
- [x] C7 Removing a copy deletes the conversation folders the import created. Removal after
  cutover keeps them (Phase 8)
- [x] C8 A session-capable sibling architect with no carried transcript is not imported, and
  export and import say how to add it again (Phases 5, 6)

Sign-in and first-run screens
- [x] S1 The Machine Manager, `afx workspace start`, `add-architect` and a crashed architect's
  relaunch are held while an **identified** harness reports signed out (Phase 11, and the
  architect's ruling: an unidentified command is not held, and the gate notes that its sign-in was
  not checked)
- [ ] S2, **partly**: re-checked every 30 s, and on the first sign-in held starts run and
  architects and the Machine Manager on the sign-in screen are restarted; a builder is left
  showing "waiting for you to sign in" (Phase 11, deviation 1, accepted by the architect).
  Issue #2153 (sign-in gate: restart builders left on the sign-in screen) is the follow-up
- [x] S3 `afx spawn` refuses on a signed-out builder harness (Phase 11)
- [x] F1 Claude Code's folder-trust, onboarding, bypass-permissions and sign-in screens are named
  on every surface. Tested on live recordings; Playwright at 360 px (Phase 10)
- [x] F2 Trust decisions recorded at export, validated at import, offered once on a terminal at
  import or the next `afx workspace start` (Phases 3, 5, 9)

Whole move
- [x] E1 `spec-2104-workspace-move.e2e.test.ts`: two scratch machines, each with its own Tower,
  HOME and harness stub, every step through the built `afx`, the architect resumed with
  `--resume <id>`. It runs in CI's Tower integration job (`test.yml`) (Phase 12)
- [x] E2 Export, import and cutover refuse at once on Windows with `not supported on Windows` and
  one reason, and so do Tower's import and cutover routes. Fixed during review: cutover had said
  "does not run on Windows". The sign-in gate's Machine Manager and relaunch tests run on Windows;
  the `afx spawn` (S3) suite and the scratch-Tower sign-in e2e skip there, as spawn's other
  worktree suites do
- [x] O1 / O2 Owner's rulings T4 ("carry") and L1 ("rehearse"), at spec-approval

## Deviations from Plan

- **Phase 1**: the migration is **v26**, not the plan's v24. Time reporting (PR #2115) took v24
  and the Machine Manager rename (#2126) took v25. `setArchitect`/`setArchitectByName` became one
  `ON CONFLICT DO UPDATE` writer, so `imported_from` survives, as the plan said.
- **Phase 2**: added `entries.ts`, the per-entry rules shared by the writer and both reader passes,
  which was not in the plan's file list. Node's `createReadStream`/`createWriteStream` close a
  caller's descriptor on `destroy()`, so both passes use small streams that own nothing.
- **Phase 3/4**: `rows.ts` was split into `readRawExportRows` and `classifyExportRows` so the
  command reads the rows once. A builder whose spawning architect does not travel is written with
  `spawned_by_architect` NULL and named; Tower already routes NULL to main.
- **Phase 4**: the git-credential refusal checks every config file that would travel (worktree,
  submodule and nested-repository configs), not only `.git/config`.
- **Phase 5**: the route's logic is tested through `answerImportRecords` over a scratch database,
  plus a scratch-Tower e2e for the HTTP wiring, instead of the plan's test layout.
  `parseJsonBody` was fixed in place: it decoded each chunk on its own, which broke a multi-byte
  character split across chunks.
- **Phase 6, architect's additions**: export warns about a builder worktree outside the workspace;
  the containment rule moved to one leaf module; I3a, and its `~/Library` and `~/AppData`
  entries; A1 (`.env*` links named and travelling as links); A2 (import names its Tower); C3
  (transcripts naming several cwds inside the workspace travel); C4 (export reads `global.db` back
  to v17); B2 (`trustNotRead` in the manifest).
- **Phase 7**: the CLI surfaces take `copyOf` from Tower's answers rather than reading `global.db`;
  `afx status --json` has no `copyOf`. The tunnel refusal on the import and cutover routes was
  added at the architect's request.
- **Phase 8**: C5 also refuses on the dead-session branch (routing entry present, PTY gone). The
  plan named only the registry branch; the spec says "no live terminal". Removal refuses, deleting
  nothing, when a recorded conversation folder does not sit directly under this home's
  conversation root. From the second trial: a tracked `.env` travels without `--include-env`;
  `@startup` tasks run once at cutover, and cutover says when tasks first run. Ruled afterwards:
  credential-named files git tracks travel. The spec was corrected; **the approved plan still
  describes them as excluded** and was left as written.
- **Phase 9**: a malformed target `.claude.json` defers the offer like a missing one (not asked,
  said, kept for `afx workspace start`). The spec names only "no terminal" and "no file", and
  asking a question whose yes would be refused helps no one. The Tower call that records the answer
  lives in `lib/workspace-import/trust-answer.ts`, not in the plan's file list.
- **Phase 10**: at the architect's direction, the screen fixtures are live recordings of Claude
  Code 2.1.340 (signed out, scratch home, no key sent), not written text. A screen the recognizer
  names is `not-ready` at once (architect confirmed); unrecognized screens keep the 45 s grace.
- **Phase 11**: four deviations, the architect accepting (1), (2) and (4) as they are ((1) at the
  PR's integration review, 2026-12-09):
  1. builders on a sign-in screen are not restarted, because their launch script relaunches them,
     not Tower; S2 is therefore met only in part;
  2. only the crash relaunch is gated, not #1264's clean-exit fresh restart nor the Machine
     Manager's own crash relaunch;
  3. `HeldStart.signInCommand` is nullable and gained `words`;
  4. a held crash relaunch is lost with Tower, like every held start (the spec keeps them in memory
     only).

  The architect's later ruling: only an identified harness is gated. The approved spec's S1 text
  was left alone.
- **Phase 12**: two wording bugs found by reading the real E2E output were fixed in place (import's
  next steps used the builder id where `afx spawn` takes the issue; cutover's "Each of its
  architect has"). The afx skill turned out to have a fourth copy, under the repository root's
  `.codex/`.
- **Review phase**: the branch's Windows run failed 29 Spec 2104 unit tests. Fixed:
  - test fixtures: row keys not in Tower's canonical Windows form, POSIX modes, a PATHEXT-less
    `claude`;
  - the trust listing printed `.claude\settings.json` on Windows; it now always prints `/`;
  - the cutover suites now skip on Windows, as the import suites already did, with the Windows
    refusals tested on POSIX by forcing the platform;
  - one shared "not supported on Windows" wording, which fixed cutover's text against E2, now also
    used by Tower's import and cutover routes.

  A second Windows run left two fixture regexes with a POSIX path, fixed since. The PR's CI found
  two more e2e problems, both fixed:
  - the import e2e tests still pinned output from before A2;
  - the sign-in scratch-Tower e2e kept its workspaces in the temp directory, which Tower hides on
    Linux. They moved under `~/.agent-farm/test-workspaces/`.

## Consultation Feedback

This was the third project of the review trial: one spec round and one plan round, no per-phase
implementation review (`porch.consultation` impl lanes: none). This project's lanes are Codex and
Claude; Gemini is not configured. No `CONSULT_ERROR`.

### Specify Phase (Round 1)

#### Codex (REQUEST_CHANGES, high)
- **Concern**: Q1 (trust flags) and Q2 (which side is live at cutover) unresolved → **N/A**: put
  to the owner by the architect's instruction; ruled T4 and L1 at spec-approval (O1, O2).
- **Concern**: conversation selection unsafe under lossy folder encoding → **Addressed**:
  per-session selection by recorded `cwd`, failing closed; collision test.
- **Concern**: real-path folders missed → **Addressed**: X3 refuses a path whose real path differs.
- **Concern**: no row validation contract → **Addressed**: Row validation section and I2a.
- **Concern**: disk check trusts the manifest's size → **Addressed**: I6 computes from entries.
- **Concern**: "no other table is read" is wrong → **Addressed**: X4 names the two reads.

#### Claude (REQUEST_CHANGES, high)
- **Concern**: builder conversation hijack through a merged folder → **Addressed**: I4 refuses an
  existing folder; folders claimed by exclusive create.
- **Concern**: a sibling architect with no carried conversation is pruned on start →
  **Addressed**: C8.
- **Concern**: checksums against a running export → **Addressed**: checksums over written bytes;
  Codev reads and writes the tar itself.
- **Concern**: `cron_tasks.last_output` outside the canary net → **Addressed**: only `task_name`
  and `enabled` travel; canary in `last_output`.
- **Concern**: C5/C7 unscoped after cutover → **Addressed**: both scoped to copy state.
- **Concern**: address-name refusal vs the partial index → **Addressed**: explicit names only,
  re-checked inside the transaction.
- Smaller suggestions (random E2E path, harness reported as found, `@startup` after cutover, scope
  note) → **Addressed**.

### Plan Phase (Round 1)

#### Codex (REQUEST_CHANGES, high)
- **Concern**: archive reopened between validation and extraction → **Addressed**: one descriptor,
  extraction re-validates.
- **Concern**: `readCloudConfig()` reads the API key → **Addressed**: `readSourceIdentity`.
- **Concern**: wire types belong in `codev-types` → **Addressed**.
- **Concern**: I7 first-run prediction and X2 reporting untested → **Addressed**.
- **Concern**: Phase 8 restart criterion contradicted S2 → **Addressed**: two cases.
- **Concern**: the unknown-manifest-field refusal is cuttable → **Rebutted**: kept as a two-line
  check that keeps format-version discipline.

#### Claude (REQUEST_CHANGES, high)
- **Concern**: Playwright tests would hit the live Tower → **Addressed**: routed through
  `SITE_MANAGER_SUITE` (now the Machine Manager suite's config).
- **Concern**: through-symlink rule too narrow → **Addressed**: any entry under a symlink entry.
- **Concern**: `readTrustFlags` needed a phase early → **Addressed**.
- **Concern**: accessors had no database parameter → **Addressed**.
- **Concern**: coverage gaps (`tar -tzf`, long names, C3 text, E2E worktree check, read-back
  report) → **Addressed**.

### Review (PR) Phase (Round 1)

#### Codex (REQUEST_CHANGES, high)
- **Concern**: after a lost Tower answer, import took any `ROW_EXISTS` from its dry-run probe as
  proof its own write landed. Another operation registering the path meanwhile would have been
  reported as a complete import with no import record, label, hold or first messages →
  **Addressed** (1c340b7bd): Tower's dry-run answers carry `imported`, the import record it holds
  for the path with its archive hash. Only a record with this import's hash counts as written. Rows
  without it mean the import is not complete, and nothing is removed, since those rows may point at
  the files. Test: the write never arrives, another write registers the path, then the probe.
- **Concern**: required CI and the Windows run had not finished → **N/A** at review time; the PR
  is reported ready only when every check is green.

#### Claude (APPROVE, medium)
- **Concern**: import never re-checked a carried transcript's recorded `cwd`. A folder named
  `encode(ws)-…` passes the name rule, but `-x-ws-other` is also `/x/ws-other`'s folder, so a
  crafted archive could seed a sibling path's conversations or `memory/` → **Addressed**: after
  extraction and before any row is written, import applies export's own rule to each conversation
  folder (`conversationFolderContentRefusal` in `lib/workspace-export/conversations.ts`, the
  module that holds export's selection). Every transcript names only known paths or paths inside
  the workspace; there is at least one transcript; and a folder that is not a known path's own
  holds only transcripts and their session folders. Otherwise import fails and removes what it
  wrote. It runs in the CLI, not Tower's route, so Tower's event loop never reads transcripts.
  A dry run cannot check it (nothing is extracted yet). Tests: four refusals, each failing with the
  rule switched off, and one subfolder session that travels.
- **Concern**: `.envrc` is not treated as an env file → first recorded as a follow-up, since the
  spec's rule was `.env` and `.env.*`; then **Addressed** at the architect's integration review
  (below).
- **Concern**: for a workspace whose encoded folder name exceeds 200 characters, subfolder
  transcripts are not matched (fail closed) → **N/A** here; named under Follow-up Items.
- **Concern**: `answerCutover` shadowed its `body` parameter → **Addressed** (renamed). The
  imported workspace root's own mode does not travel (the part root has no entry) → **N/A**;
  named under Follow-up Items.
- **Concern**: the approved plan still describes tracked credential files as excluded → **N/A**:
  already disclosed in this review and the PR, for the architect.

Rebuttal files: `codev/projects/2104-afx-workspace-export-import-mo/2104-specify-iter1-rebuttals.md`,
`2104-plan-iter1-rebuttals.md` and `2104-review-iter1-rebuttals.md`.

### Architect's integration review (after the owner approved the PR)

Three things, each verified against the files:
- **`.envrc` is an env file** → **Addressed**: the afx skill and agent-farm.md promise that untracked
  `.env*` files stay behind, and `.envrc` (direnv) often exports secrets. It now follows `.env`'s
  rule: untracked stays behind unless `--include-env`, tracked travels, a link is named. The X8
  canaries gained one in `.envrc`, the pinned "is not" test was flipped, and the spec's table, the
  CLI help and agent-farm.md (both copies) say `.envrc`.
- **The spec named the wrong schema versions** → **Addressed**: the migration is v26, and
  `global.db` before it is at v25 (the spec said 24 and 23).
- **S2 was ticked as done** → **Addressed**: it is met in part (deviation 1), and the review says so
  with its follow-up, issue #2153 (sign-in gate: restart builders left on the sign-in screen).

## Lessons Learned

### What Went Well

- Reading the by-hand move recorded in the issue against the code before writing the spec found
  the facts that shaped it. Resume needs the transcript on disk, or `main` starts fresh and
  siblings are pruned, so conversations land before rows. `afx workspace stop` deletes builder
  rows, so export runs on a running workspace. The cron scheduler fires tasks of stopped
  workspaces, so a copy needs a hold.
- Two trials on a scratch target, run mid-implementation the way the feature would be used,
  produced seven changes that no review would have found, each from real data. One example:
  9 of 14 transcripts on one machine named several cwds, all inside the workspace, which the
  fail-closed rule would have left behind.
- Live recordings of Claude Code's screens caught a gap that a fixture written from published text
  had hidden: the sign-in screen ends in `Esc to cancel`.
- The whole-move E2E drives the built `afx` across two scratch Towers. It caught two wording bugs
  that every unit test passed.

### Challenges Encountered

- **Migration numbering moved twice** while the branch was open (time reporting, then the rename).
  The plan's "take the next free version at merge" note made each move mechanical.
- **The Machine Manager rename (#2126) landed mid-project**: 23 merge conflicts, all mechanical,
  then the same name map applied to everything this branch added.
- **Windows**: the branch's first Windows run came only at the end and failed 29 Spec 2104 tests,
  mostly fixtures written for POSIX key and mode behaviour. A Windows run after Phase 1 would have
  caught the key pattern while it was one file.
- **Sign-in gate scope**: deciding which restarts to gate, and whether an unidentified command
  should be held, needed the architect's rulings; the reversal (only identified harnesses) came
  after Phase 11's first commit.

### What Would Be Done Differently

- Dispatch the Windows workflow after the first phase that adds tests touching paths, keys or
  modes, not only before the PR.
- Grep for every copy of a skill (four afx copies) before the phase's full-suite check, not after
  it fails.

### Methodology Improvements

- Porch could run the on-demand Windows workflow (or at least remind) at the first phase whose
  diff touches platform code, rather than leaving it to the PR.
- The review trial skipped per-phase code review. Here, the architect's trials and the E2E found
  the defects that reached review, and the spec and plan rounds caught the design problems. That
  is evidence for the trial's shape on a project with an available scratch-target trial; it would
  be thinner without one.

## Architecture Updates

- Routed: cold — `codev/resources/arch.md` "Imported workspaces and copy state (Spec 2104)"
  (written in Phase 12): the commands, the `workspace_imports` table (v26), `imported_from`, what
  makes a copy and what reads it, cutover and the tunnel refusal.
- Routed: cold — `codev/resources/arch.md` new section "Sign-in gate and first-run screens (Spec
  2104: #2102, #2047)": the recognizer and its positive-identification rule, where the words live,
  the gate's held starts (memory only, keys, 30 s re-check, SIGKILL restart so the crash relaunch
  resumes), identified harnesses only, and `afx spawn`'s own check. The Machine Manager's state
  paragraph now names `not-signed-in` and the immediate `not-ready` on a named screen.
- No hot-tier change: the copy state and the sign-in gate are subsystem detail. The one
  cross-cutting fact (Claude Code's transcript must be on disk before Tower reads a session id)
  went to cold lessons, below; `arch-critical.md` is at its cap.

## Lessons Learned Updates

- Routed: cold — Testing — record a harness's screens live; a fixture written from published text
  can hide the very gap the recognizer has (with the no-key, scratch-home recipe).
- Routed: cold — Testing — read the real output an E2E produces, not only its assertions.
- Routed: cold — Testing — porch's checks never run `*.e2e.test.ts`, so a phase that changes what
  an e2e pins runs it itself; e2e workspaces go under `~/.agent-farm/test-workspaces/`, not the
  temp directory, which Linux CI hides.
- Routed: cold — Architecture — Claude Code's transcript must be on disk before Tower reads an
  architect's session id; land conversations first, rows last.
- Routed: cold — Architecture — `git check-ignore` never reports a folder holding a tracked file as
  ignored, so it is a safe way to skip dependency folders in a walk.
- Routed: cold — Architecture — Node's file streams close a caller's descriptor on `destroy()`
  even with `autoClose: false`.
- Routed: cold — Documentation — the afx skill has four copies and a shipped-hash history to
  regenerate.
- Routed: cold — Process — a mid-implementation trial on a scratch target found what reviews could
  not.
- No hot-tier change: each is specific to a subsystem or recipe; `lessons-critical.md`'s existing
  "verify the real user path end-to-end" entry already carries the general rule.

## Flaky Tests

- `src/agent-farm/__tests__/peer-pipeline.test.ts` › "a backlog of held mail", Windows only, one
  test or the other per run:
  - "drains in order against R's own limit with C's raised, none refused": `expected [] to have a
    length of 30 but got +0` at line 321, after `t.advance(5 * SECOND)`. Failed on this branch's
    run 48195902646, and earlier on another branch's (air-2113, run 47988796014).
  - "drains in order against C's per-pair limit, none refused; this Tower's own cap holds it at
    50": failed on this branch's run 48197242978.

  It was flaky before this branch and is unrelated to it: none of the functions this branch changed
  near it (`heldSummary`, `countHeld` in `db/mailbox.ts`, `isOverTunnel`) is on the pipeline's path.
  Left running, not skipped.
- Not flaky, environment: `apps/web` `Terminal.*` tests fail on this machine's Node 25
  (`localStorage` undefined without `--localstorage-file`). They are not in porch's checks.

## Follow-up Items

- #2129: stream the archive from stdout to stdin, so the source needs no disk for it (ruled out of
  this project after the first trial).
- #2106: the original and the copy working together, including a top-up import (no `--replace`
  here).
- Windows support for export, import and cutover (paths, links and conversation folders).
- A different absolute path on the new machine (path rewriting), refused today.
- The trust offer's listing shows MCP servers and hooks, as the spec names. Other commands a
  project settings file can name (`statusLine`, `apiKeyHelper`) and enabled plugins may also run
  once a folder is trusted; unverified.
- Spec 2104 code reads `<home>/.claude.json` and `<home>/.claude/projects` only; `CLAUDE_CONFIG_DIR`
  is not honoured.
- Below about 70 columns a real Claude Code wraps its question line, and the screen reads
  unrecognized (the safe direction) rather than named.
- The sign-in gate does not gate #1264's clean-exit fresh restart or the Machine Manager's own
  crash relaunch.
- **S2 for builders** (issue #2153): after the first sign-in, restart builders left on Claude
  Code's sign-in screen. Tower does not relaunch a builder (its launch script does), so `restartSignInScreens`
  skips them and they keep showing "waiting for you to sign in".
- For a workspace whose encoded conversation folder name exceeds 200 characters
  (`encodeClaudeProjectDir` truncates and adds a hash), subfolder transcripts are not matched by
  export's prefix (fail closed: fewer carried).
- The imported workspace root's own mode does not travel (the archive has no entry for the part
  root), so it takes the umask default.
