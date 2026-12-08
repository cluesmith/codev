# Specification: afx workspace export / import — move a workspace, its Tower records and its agents' conversations to another machine

<!--
SPEC vs PLAN BOUNDARY:
This spec defines WHAT and WHY. The plan defines HOW and WHEN.
-->

Issue #2104. Architect's brief: the comment "Architect's brief for the spec" on #2104 (owner
approved the project 2026-12-08, decision main-150). Each requirement of that brief is restated
under **Constraints → Requirements from the architect's brief** and traced in
**Success Criteria**.

## Problem Statement

There is no way to move one workspace to another machine with its agents intact. A person who
wants a workspace, its architects and builders, and their conversations on a different machine
(a new laptop, a headless cloud machine) has to rebuild by hand what Codev keeps in four places:

1. the workspace folder, with its git data, builder worktrees and gitignored state;
2. Tower's rows about the workspace in `global.db`;
3. the harness's conversation files, which live outside the workspace, keyed by absolute path;
4. machine setup the move depends on: the harness signed in, its first-run screens answered,
   Tower connected to Codev Cloud.

Done by hand (issue #2104's evidence) this took an archive of the folder; `sqlite3` inserts into
`global.db` for the workspace and its architect, with `session_id`, so Tower resumed the
conversation; a copy of Claude Code's conversation folders chosen by path prefix; and reading the
schema to learn what must never travel. It worked — an architect resumed its conversation on the
new machine, a builder resumed in its worktree, and copy and original exchanged mail — but every
step was a chance to carry a secret, overwrite a row, or end up with two live architects of one
name on one repository without anyone noticing.

The same move met four further gaps, each filed separately and folded into this project by the
architect's brief: agents started before the harness was signed in stayed signed out (#2102);
every unwatched Claude Code stopped at first-run screens (#2047, newest comment); a headless
machine cannot complete `afx tower connect` because its callback assumes a browser on the same
machine (#2108); and the copy's gitignored `codev/state/` goes stale until cutover (#2106).

Who is affected: anyone running Codev on more than one machine, and specifically anyone moving
work onto a headless machine, where nobody watches a terminal.

## Current State

**Workspace folder.** Nothing in Codev archives a workspace. No package in the repository depends
on an archive library. A builder worktree under `.builders/<id>/` is a git worktree whose `.git`
file and the main repository's `.git/worktrees/<id>/gitdir` both hold absolute paths; a
worktree's `.codev/config.json` is a symlink to the main checkout by absolute path.

**Tower's rows.** `global.db` (under `CODEV_AGENT_FARM_DIR`, default `~/.agent-farm`) holds 22
tables at schema version 23. Rows about a workspace are keyed by its absolute `workspace_path`.
The `architect` row carries `session_id`: Codev mints the id itself (`--session-id <uuid>`) and
resumes with `--resume <id>` on `afx workspace start` **only if** the harness's transcript for that
id exists under the harness's folder for the workspace path. If it does not:

- `main` silently starts fresh and its stored id is overwritten;
- a sibling architect row with no terminal and no resumable transcript is **deleted** on start
  ("Pruned dead sibling architect registration").

`builders` rows carry no session id. `afx spawn <id> --resume` resumes the newest transcript in
the harness's folder for the worktree path. Tower's startup reconcile never starts, stops or
deletes `builders` rows; `afx workspace start` does nothing with them; `afx workspace stop`
deletes every `builders` row of the workspace.

**Cron.** Task definitions live in the workspace (`.af-cron/*.yaml`); `cron_tasks` holds only state
(`last_run`, `last_result`, `last_output`, an `enabled` override), keyed by
`sha256("<path>:<name>")`. Tower's scheduler ticks every 60 s over **every registered workspace,
running or not**. So a copied folder whose path enters `known_workspaces` fires its cron tasks on
the new Tower at the next matching minute — the same tasks the original still fires.

**Conversations.** Of the three harnesses on main (Claude Code, Codex, OpenCode; Gemini is
retired and fails closed), only Claude Code has Codev's `session` capability. Its transcripts are
`~/.claude/projects/<encoded path>/<session>.jsonl` (plus a per-session folder), where the
encoding replaces every character outside `[A-Za-z0-9]` with `-` after NFC normalisation, and a
name over 200 characters is cut to 200 and suffixed with a hash. The encoding is lossy: `/a/codev`
and `/a/codev-x` share a prefix. Codex and OpenCode agents always start fresh in Codev.

A resumed Claude Code conversation inherits the original session's session-scoped scheduled tasks
(issue #2104's evidence); they fire on the new machine.

**Secrets on a machine.** The Tower state directory holds `cloud-config.json` (cloud API key
`ctk_…`, tower id, slug, server URL), `local-key` (the Tower's local auth key), `machine-id` (a
random UUID sent at registration), `ide-connection-token`. A copied `cloud-config.json` would share
one cloud key between two Towers. The harnesses keep credentials and sign-in state in their own
homes (Claude Code: `~/.claude/.credentials.json` or the OS keychain, and `~/.claude.json` with
onboarding, trust and account state; Codex: `~/.codex/auth.json`).

**Sign-in and first-run screens.** Tower starts the Site Manager, and architects on
`afx workspace start`, whether or not the harness is signed in. Spec 2041's harness check already
reads sign-in state (`claude auth status --json`; `codex login status`; OpenCode: not knowable) on a
10-minute refresher. No code on main writes a harness's trust or onboarding flags; the screen
gate only treats a trust dialog as busy, so mail is held and the agent reads "not ready".

**Headless connect.** `afx tower connect` opens `{server}/towers/register?callback=http://localhost:<port>/callback`,
waits 120 s for the callback, then asks `Paste registration token from browser:`; it redeems the
token at `POST {server}/api/towers/register/redeem {token, name, machineId, claimSlug?}` →
`{towerId, apiKey, slug?, name?}` and writes `cloud-config.json`. No device-code flow exists; no
code detects a machine without a browser.

**Peer relay.** Tower-to-Tower messaging (Spec 1967) carries only `message` and `query` kinds with
a 48 KiB text body, 60 messages/min per Tower. It cannot carry files.

## Desired State

A person moves a workspace with two commands and a file copy:

```
old$ afx workspace export                 # → ./myrepo-20261208-0115.codev-workspace.tar.gz
     (copy the file to the new machine, by any means — not Codev's concern)
new$ afx workspace import myrepo-20261208-0115.codev-workspace.tar.gz
new$ afx workspace start                  # architects resume their conversations
```

- **Export** writes one archive: the workspace folder without dependency and build folders, the
  workspace's rows of four tables, and Claude Code's conversation folders for the workspace's
  paths. It never carries a credential, token, key or sign-in file, and it changes nothing on
  the source.
- **Import** recreates the workspace at the **same absolute path**, refusing anything already
  present rather than merging. Architects resume from their `session_id` on
  `afx workspace start`; builders are registered and stopped until the person resumes them.
- **The import is a copy until the person declares the cutover.** Every surface says so; the
  copy's cron tasks do not fire; each resumed architect's first message tells it it is a copy and
  to list and cancel scheduled tasks inherited from the original session; mail to a stopped
  imported builder says where its original ran instead of being held.
- **A fresh machine does not strand agents**: Tower does not start an agent whose harness is
  signed out and starts it when the sign-in appears (#2102); an agent waiting at a harness
  first-run screen says so by name (#2047), and what Codev may answer for the person is the
  owner's ruling.
- **A headless machine can connect** with a device code entered on any device (#2108).

## Success Criteria

Each criterion names how it is checked. "Test" means an automated test in the repository; "scenario"
means the end-to-end scenario in **Test Scenarios → E2E-1**. Criteria under **Owner decisions** are
completed at spec-approval from the owner's rulings.

### Export

- [ ] **X1** `afx workspace export [workspace] [--output <file>] [--include-env] [--exclude <pattern>]…`
  writes exactly one file in the archive format below, mode `0600`. `[workspace]` is a path or an
  address name; omitted, the workspace containing the current directory. An unknown workspace is
  an error naming `afx workspace list`. *(test)*
- [ ] **X2** The archive holds the workspace folder (including `.git`, builder worktrees under
  `.builders/`, and gitignored files such as `codev/state/`), minus: dependency and build folders
  (the list under **Archive contents**) when git ignores them; the credential files under
  **Never in the archive**; `.env*` unless `--include-env`; anything matching `--exclude`; the output
  file itself. Symbolic links travel as links, never followed. Sockets, FIFOs and devices are
  skipped. Every excluded credential file and `.env*` file is named by path in the output; excluded
  folders are named by path with their total size; with `--include-env` each included `.env*` file
  is named. *(test)*
- [ ] **X3** Export **refuses**, writing nothing, when: the workspace path is, or holds, the home
  directory, the Tower state directory, `~/.claude`, `~/.codex`, `~/.config` or `~/.ssh`; any git
  remote URL in the repository or a worktree carries a password or token in its userinfo, or the
  git config sets an `Authorization` `http.extraheader` (the refusal names the remote or key and
  says how to fix it); the folder is not the top of a git repository; the workspace path, or a
  known worktree path, is reached through a symbolic link (its real path differs from the path
  Tower stores), since resume on the source reads the real path's folder and the copy could not
  reproduce it; the workspace is a copy that has not been cut over; the platform is Windows.
  *(test, one per refusal)*
- [ ] **X4** `rows.json` holds the workspace's rows of `known_workspaces`, `architect`, `builders`
  and `cron_tasks`, with the columns listed under **Table-by-table**; runtime columns are not
  written. No other table is serialized. Export also reads, without carrying, `workspace_imports`
  (to refuse an uncut copy, X3) and the count of the workspace's held `mailbox` rows (to report
  what stays behind). *(test)*
- [ ] **X5** Claude Code conversations are selected **per session** by the rule under
  **Conversations**: a transcript travels only when its recorded `cwd` is a known path or lies under
  the workspace path; a transcript whose `cwd` is missing, malformed or outside is not carried and
  is counted in the output. The output prints one line per agent row: `carried (N sessions, size)`,
  or `not carried: <reason>`. *(test with synthetic transcripts, including a `/x/ws` vs `/x/ws-other`
  prefix pair, a `/x/a.b` vs `/x/a-b` same-name collision in one folder, and a transcript with no
  `cwd`)*
- [ ] **X6** Export changes nothing on the source: `global.db` is opened read-only, and no file in
  the workspace is created, changed or removed other than the output file when it is written
  inside the workspace. *(test: row dump and file listing with mtimes, before and after)*
- [ ] **X7** Export works on a running workspace. A `.jsonl` transcript being written is copied up
  to its last complete line. *(test: a transcript with a partial last line)*
- [ ] **X8** **Secret canaries**: with a distinct canary string planted in every file under **Never
  in the archive** (Tower state files, harness credential and state files, a workspace `.env`, each
  credential-file pattern) and in a `cron_tasks.last_output` row, the decompressed archive —
  `rows.json` and `manifest.json` included — contains none of the canaries; with `--include-env` it
  contains the `.env` canary and no other. *(test)*

### Import

- [ ] **I1** `afx workspace import <archive> [--dry-run]` requires a running Tower (as
  `afx workspace remove` does) and refuses at once on Windows.
- [ ] **I2** Before writing anything, import checks: the archive's format and version, every
  part's checksum, and every entry's path — no absolute path, no `..`, no entry outside the
  workspace path or the conversation root, no hard link, no device file, and no entry written
  through a symbolic link created by an earlier entry. A failed check is a refusal naming the
  entry. *(test with crafted archives)*
- [ ] **I2a** Every row in `rows.json` passes **Row validation** before anything is written; a row
  that fails is a refusal naming the table, the row and the rule. *(test per rule)*
- [ ] **I3** **Same absolute path.** The workspace is created at exactly the manifest's
  `workspacePath`. Missing parent directories are created when the user may create them; when it
  may not, import refuses naming the path and why it must be that path. An archive from another
  platform family whose path cannot exist here (a Windows path) is refused. *(test)*
- [ ] **I4** **Never overwrites.** Import refuses, naming each item, and writes nothing, when any of
  these is present: anything at the workspace path (even an empty folder); a `known_workspaces`,
  `architect`, `builders`, `cron_tasks` or `workspace_imports` row for the path; another workspace
  already using the archive's explicit `address_name` under the address-name rules of Spec 1940 (an
  archive with no explicit name is addressed by its basename, and a basename shared with another
  workspace is tolerated exactly as Spec 1940 tolerates it today); any **conversation folder** the
  archive would write — the folder, not only a file in it, because builder resume picks the newest
  transcript in its folder and a pre-existing session there could be resumed in place of the
  imported one (the #1145 class). `--dry-run` reports every refusal at once and every item it would
  write, and writes nothing. The checks are not trusted across the gap to the write: the workspace
  path and each conversation folder are claimed by an exclusive create, the rows' primary keys
  refuse a duplicate, and the address-name rule check runs again inside the row transaction, so
  anything that appears after the check is still a refusal. *(test, one per item)*
- [ ] **I5** On success: the folder is in place; the conversation files are in place before any row
  is written; the rows are written in **one transaction** with runtime columns reset, `imported_from`
  set on each `architect` and `builders` row, and a `workspace_imports` row (**Data contract**); and one
  first message per architect is queued in the mailbox (**C3**). *(test)*
- [ ] **I6** Import's validation pass (I2) computes the archive's uncompressed total from the entries
  themselves; it must equal the manifest's `uncompressedBytes` (a mismatch is a refusal), and the
  computed total is what is checked against free disk space before writing. A failure after the
  first write removes exactly what this import wrote — the workspace folder and the conversation
  folders it created — and nothing else, and exits non-zero naming what it could not remove. *(test with an injected failure after the folder and before the rows)*
- [ ] **I7** Import prints what it wrote, what it did not carry (from the manifest), the source
  Tower, and the next steps on this machine: the harness sign-in command if signed out, the outcome
  of the trust offer (F2: re-applied, declined, or kept for `afx workspace start`), the first-run
  screens the agents will still show (F1), `afx workspace start`, and how cutover works.

### Copy until cutover

- [ ] **C1** A workspace with a `workspace_imports` row and no `cutover_at` is **a copy**. It is
  labelled as such, naming the source Tower and export time, in: import's output; `afx workspace start`
  output; `afx workspace list` (and a `copyOf` field in `--json`); `afx status`; Tower's workspace
  listing API; and the workspace's header on the dashboard. *(tests; dashboard verified with
  Playwright)*
- [ ] **C2** A copy's cron tasks do not fire, including `@startup` tasks, until cutover. The
  `known_workspaces` row and the `workspace_imports` row are written in the same transaction, so
  no scheduler tick can see one without the other. `afx cron list` shows each such task as
  `held: copy until cutover`. *(test)*
- [ ] **C3** Each imported architect's first message, queued at import and delivered through the
  mailbox and render gate at its first clear prompt, says: it is a copy of architect `<name>` of
  this workspace, resumed from an export of `<tower>` taken `<time>`; the original may still be
  live there; and — when its conversation was carried — that its conversation may carry the
  original session's scheduled tasks, which now fire on this machine too, so it should list them
  (in Claude Code, `CronList`) and cancel any that must not run here. Import's output says the
  same about scheduled tasks. *(test of the queued row and its text)*
- [ ] **C4** Builders arrive registered and stopped: `afx workspace start` does not start them.
  `afx spawn <id> --resume` resumes one from its carried conversation and, while the workspace is a
  copy, first prints that its original may still be running on `<tower>` and that two builders on
  one branch will conflict. *(test; resume path in the scenario)*
- [ ] **C5** While the workspace is a copy, `afx send` to an imported builder with no live terminal
  is **refused, not held**, and exits non-zero: `<id> is stopped on this Tower. It came by import from
  <tower> (exported <time>), where its original may still be running. Resume it here with: afx spawn
  <id> --resume`. After cutover, and for builders that did not come by import, sends behave as
  today. *(test: copy, cut-over, and local builder)*
- [ ] **C6** **The original stays live while the copy rehearses; cutover is declared on the copy**
  (owner's ruling L1, main-152). Before cutover the copy's architects run, labelled as copies (C1),
  and its cron tasks are held (C2). `afx workspace cutover [workspace] [--yes]`, run on the copy's
  machine:
  - refuses a workspace that is not a copy, including one already cut over;
  - on a terminal, asks once, defaulting to No: `This makes <workspace> on this Tower the live one.
    Codev does not stop the original on <tower>; stop it there yourself. Continue? [y/N]`. Off a
    terminal it needs `--yes`, and without it refuses;
  - sets `cutover_at`. The workspace is then no longer labelled a copy, and its cron tasks fire at
    their next matching minute. `@startup` tasks run only at Tower boot, so a copy's `@startup`
    tasks next run when Tower next starts;
  - queues one mailbox message for each architect of the workspace, delivered through the gate:
    this workspace is now the live one, cut over at `<time>`, and the original on `<tower>` is
    for the person to stop;
  - prints the command to run on the original's machine, `afx workspace stop` from `<path>` there,
    and says that until then both sides' architects are live.

  **Codev never touches the original.** Cutover sends nothing to the original's Tower and changes
  nothing there. *(tests: each refusal; prompt and `--yes`; cron release; the queued messages; the
  printed command; no request to any other Tower)*
- [ ] **C7** `afx workspace remove` of a **copy** (not cut over) also removes the conversation
  folders its import created (as recorded in `workspace_imports`), listing them in its report before
  deleting; it removes no other conversation folder. Removing a workspace **after** cutover leaves
  those folders in place — they are then the workspace's own history — and names them in its report.
  In both cases the `workspace_imports` row is purged with the other records. *(test: copy and
  cut-over)*
- [ ] **C8** A sibling architect (not `main`) whose harness has Codev's session capability and whose
  conversation is not carried is **not imported**: Tower would prune such a row on the first
  `afx workspace start` (a session-capable sibling with nothing to resume). Export and import name
  it, with how to add it again on the new machine (`afx workspace add-architect --name <name>`).
  `main` in the same situation is imported with `session_id` NULL and starts fresh; a sibling on a
  harness without the session capability (Codex) is imported and starts fresh, as Tower treats it
  today. *(test)*

### Sign-in before agents (#2102)

- [ ] **S1** Tower does not start the Site Manager or an architect (`afx workspace start`,
  `afx workspace add-architect`, a crash relaunch) when the harness check reports **signed out**.
  The agent shows `not signed in` with the harness's sign-in command (Claude Code:
  `claude auth login`; Codex: `codex login`) in `afx workspace start` output, `afx status`,
  `afx manager status`, `afx site` and `GET /api/site`. A sign-in state of **unknown** (OpenCode;
  a check that failed) starts the agent as today and logs why. *(test with stub harness CLIs)*
- [ ] **S2** While any agent is held back for sign-in, Tower re-checks that harness every 30 s.
  Within 60 s of the check reporting signed in, it starts every held-back agent, and restarts any
  agent of that harness whose screen is positively identified as the harness's sign-in screen.
  Held-back starts are kept in Tower's memory: after a Tower restart the Site Manager is checked
  again at boot, and a held-back workspace needs `afx workspace start` again (which says so).
  *(test)*
- [ ] **S3** `afx spawn` refuses when the builder's harness reports signed out, naming the sign-in
  command. *(test)*

### First-run screens (#2047)

- [ ] **F1** For Claude Code, the screen classifier positively identifies the folder-trust
  question, the onboarding/theme screens, the bypass-permissions warning and the sign-in screen,
  each from a recorded synthetic screen (no real path or account). An agent at one of them reads
  `waiting for your answer in its terminal: <what the harness asks>` — and the sign-in case reads
  `waiting for you to sign in` — in `afx status`, `afx manager status`, `afx site`,
  `GET /api/site`, the Site Manager's header on the page (with the way to answer: its pane), and
  as the hold reason on mail to that agent. An unrecognised screen keeps today's wording. Codex and
  OpenCode screens keep today's wording. *(tests; page at 360 px width without truncating the
  instruction, verified with Playwright)*
- [ ] **F2** **Trust decisions travel, and are re-applied only with the person's yes on a terminal**
  (owner's ruling T4, main-151). F1's naming is the base everywhere: any screen not answered by
  this step is named and waits for the person.
  - **Export** records, for each **known path** whose conversations travel (the workspace path and
    its worktree paths), only whether the source's Claude Code had trusted it: the boolean
    `projects["<path>"].hasTrustDialogAccepted` in the source's `~/.claude.json`. It reads no other
    key of that file and writes the result to the manifest's `trust` list. A missing, unreadable or
    malformed file, or a path with no entry, records nothing for that path, and the output says so.
  - **Import validates the list** like the rows (I2a): each entry names Claude Code, a known path of
    this archive (the workspace path, or a directory under its `.builders/` that the archive's folder
    holds as a git worktree), appears once, and holds a boolean. Any other entry refuses the whole
    import.
  - **Import offers, once, on a terminal** (stdin and stdout are both a TTY), after the import
    itself has succeeded. It lists each path the source had trusted. Under each path it shows what
    trusting that folder will let run there, read from the imported files: the MCP server names in
    `.mcp.json`, and the hook events with their commands in `.claude/settings.json` and
    `.claude/settings.local.json`. It then asks
    `Re-apply these Claude Code trust decisions on this machine? [y/N]`, defaulting to No. No flag
    answers it, `--yes` included, and it is never offered in non-interactive use.
  - **On yes**, import sets `hasTrustDialogAccepted` to true for exactly those paths, where the
    target's entry is absent or false, and changes no other key. The write is atomic (a temporary
    file in the same folder, then a rename, keeping the file's mode). Import refuses to write, saying
    so, when the target file is not valid JSON or its `projects` is not an object. It reads the file
    back afterwards and reports any path whose value did not hold, since a running Claude Code can
    rewrite the file.
  - **Deferred once.** If import could not ask — not a terminal, or the target has no
    `~/.claude.json` yet because Claude Code has never run there — the offer is kept in the import
    record. The next `afx workspace start` of the workspace on a terminal makes it, again once.
    After any answer, yes or no, it is never offered again. The deferred offer shows the same
    per-path list of MCP servers and hook commands, **read from the workspace's files at the time
    of asking**, not at import. It is made only by the `afx workspace start` command in the person's
    terminal (stdin and stdout both a TTY). Tower never makes it, an agent never makes it, and it is
    never made off a terminal. A start with no terminal leaves the offer pending and says so.
    (Architect's conditions, 2026-12-08: this deferral is the main use, since a fresh machine has
    no `~/.claude.json` at import.)
  - Onboarding and theme, the bypass-permissions warning and sign-in are machine-wide, not per path.
    They do not travel; F1 names them and the person answers them. Codex trust and other harnesses'
    trust do not travel.

  *(tests: export reads only the boolean, with a canary in every other key of a scratch
  `~/.claude.json`; list validation refusals; offer text with an `.mcp.json` and a hook; no offer
  off a terminal; yes writes only those keys; no leaves the file byte-identical; a malformed target
  file is not written; the deferred offer is made once at start and never again; the deferred
  offer shows a hook added to the workspace after import; a start off a terminal, and a start
  Tower performs on its own, leave it pending)*

### Headless connect (#2108)

- [ ] **H1** `afx tower connect --headless` runs the device-code flow in **Headless connect
  contract** exactly; it is also chosen when no browser can be opened (Linux with neither
  `DISPLAY` nor `WAYLAND_DISPLAY`; or `SSH_CONNECTION` or `SSH_TTY` set). `--no-headless` forces
  today's browser flow. `--name <name>` skips the name prompt. *(test against a stub service)*
- [ ] **H2** Every answer in the contract has its stated behaviour, including 429 with
  `Retry-After` at each endpoint, `access_denied`, `expired_token` (lapsed, used, unknown or lost
  answer — saying nothing was registered), and `invalid_request`. *(test per answer)*
- [ ] **H3** `deviceCode` and the registration token never appear in output, logs or files other
  than as today's redeem sends the token. *(test: output and log capture)*
- [ ] **H4** A 404 at step 1: with `--headless`, stop and say the service does not offer device
  sign-in yet and how to use the browser flow; when headless was only auto-chosen, say so and run
  today's flow with its paste prompt shown at once. (Staging and production answer 404 until the
  service ships; this path is exercised.) *(test)*
- [ ] **H5** The browser flow and its pasted-token prompt behave as today. *(existing tests pass)*

### Whole move

- [ ] **E1** The scenario E2E-1 passes in CI: export from a scratch workspace under a scratch Tower
  state directory and scratch home, import into another scratch state directory and home, start
  it, and the architect row resumes the carried session (same `session_id`; launch carries
  `--resume <id>`). No real conversation, account name or machine path appears in any fixture or
  test.
- [ ] **E2** Windows: `afx workspace export`, `import` and `cutover` exit at once with
  `not supported on Windows` and a one-line reason. The sign-in gate (S1–S3) and headless connect
  (H1–H5) are platform-neutral and run on Windows.

### Owner decisions (completed at spec-approval)

- [x] **O1** Ruled by the owner 2026-12-08 04:07 UTC ("RULED main-151: carry"): option **T4**, written
  into F2. The risks he accepted are stated under Q1.
- [x] **O2** Ruled by the owner 2026-12-08 04:09 UTC ("RULED main-152: rehearse"): option **L1**,
  written into C6. His direction for later (the original and the copy working together) is recorded
  under **Later: the original and the copy working together**; nothing is built for it.

## Constraints

### Requirements from the architect's brief (comment on #2104, 2026-12-08)

The issue carries no **Baked Decisions** section. The architect's brief is binding and checked item
by item at the gate; its requirements, restated:

1. **Nothing that signs anything in ever travels.** No credential, token, key or sign-in file of
   any harness, of Tower (cloud settings, local key, machine id), or of the workspace (`.env*` only
   when the person asks by flag, and named in the output). The spec lists what is excluded and how a
   test proves it. → **Never in the archive**, X2, X3, X8.
2. **Never in the archive:** `terminal_sessions`, `peer_*`, `site_manager` rows; a full
   table-by-table list with the reason for each. → **Table-by-table**, X4.
3. **Same absolute path** on both sides, or import refuses and says why. Rewriting paths is out of
   scope unless shown safe. → I3; path rewriting is out of scope (**Out of scope**).
4. **Import never overwrites.** A workspace, row or conversation already present is a refusal that
   names it. → I4.
5. **A copy is a copy until the person declares the cutover.** Builders arrive registered and
   stopped. An imported row records the Tower its original ran on, and `afx send` to such a stopped
   builder says so. → C1–C8, `imported_from`.
6. **Inherited scheduled tasks** must not fire unnoticed on the copy. → C3 (session tasks), C2
   (workspace cron tasks).
7. **The trust question is the owner's.** → Q1, O1: ruled T4 (main-151), written into F2.
8. **Headless connect:** the CLI's side of a device-code flow and what it needs from the service,
   agreed with the service before the spec fixes it; the pasted-token fallback stays. → **Headless
   connect contract** (agreed by the service side 2026-12-08, relayed by the architect), H1–H5.
9. **Harnesses:** Claude Code measured; Codex, Gemini and OpenCode carried or named as not carried.
   → **Conversations** (any harness other than Claude Code, custom ones included: not carried, named
   per agent).
10. **Windows:** say what is supported; unsupported is acceptable if the command says so at once. → E2.
11. **Testing without a second machine.** → E1, E2E-1.
12. **The four parts** (#2102, #2047, #2108, #2106) staged as plan steps or argued out with a reason.
    → **Scope of the four parts**.
13. **Out of scope:** making the machine; copying the archive between machines; databases of the
    workspace's own app.

The architect added (message, 2026-12-08): two questions belong to the owner and are put to him with
options and risks, not decided — whether Codev may set a harness's trust and onboarding flags (Q1),
and whether the copy or the original is live at cutover (Q2).

### System constraints

- **Mailbox-first messaging** (Spec 1313): the first message to an imported architect is a mailbox
  row delivered through the render gate; nothing writes a terminal directly.
- **State lives in `global.db`**, changed only by Codev code; import's row writes go through Tower
  in one transaction, as `afx workspace remove`'s record purge does.
- **The harness's conversation location is the one Codev's resume check uses** (`~/.claude/projects`
  under the home directory, as `claude-session-discovery` computes it), so export, import and resume
  cannot disagree about where a conversation is.
- **Server/client isolation** (#1189): any new wire type lives in `codev-types`; the sdk stays
  environment-agnostic.
- **Two trees:** no framework (skeleton) file changes are expected; if docs for adopters change,
  both trees get them.
- **Who reaches the new surfaces, and what they are trusted with.** Export and import are CLI
  commands run by the machine's user; import's row write is a local Tower route behind the local key,
  like every CLI route, and it takes rows, never paths to write. **The archive is untrusted input**
  to import: every entry and every row is validated (I2, I4) before anything is written, and the
  archive cannot name where its files land beyond the workspace path and the conversation root. The
  device-code flow talks only to the configured Codev Cloud server.
- **Tools:** git is required on both machines (Codev already requires it). The archive is readable
  by standard `tar`.
- **The review trial** (project 3 of 3): one review round each for spec and plan, no per-step code
  reviews, the PR review as usual.

## Assumptions

- The person can create the same absolute path on the new machine (on Linux, a Mac-style
  `/Users/<name>/…` path needs whoever owns `/` to create `/Users/<name>` first; import says so).
- The new machine has Codev (a version with this feature), git and the harness installed, and Tower
  running. Making the machine is out of scope.
- The target's Claude Code reads transcripts written by the source's version. Export records the
  source's `claude --version`; import prints it beside the target's. A transcript the target cannot
  resume falls to today's fresh-start path (the file stays; the row's id is replaced) for `main`; a
  sibling architect's row would be pruned instead, as for any sibling with nothing to resume.
- Session-scoped scheduled-task inheritance is Claude Code's behaviour, observed in the issue; Codev
  can neither list nor cancel those tasks itself. The first message (C3) is the mechanism.
- The service side builds its half of the device-code flow against the contract below (the
  architect relayed its agreement and that its builder has started).

## Solution Approaches

### Approach 1: One archive, one import, a copy marked until cutover (recommended)

`export` reads the rows read-only and writes a single gzip'd tar with a manifest; `import`
validates everything first, then writes the folder, the conversations and — last, in one Tower
transaction — the rows and a `workspace_imports` record that marks the workspace a copy. Copy state
drives the labels, the cron hold, the send refusal and the first message.

- **Pros:** one file the person can inspect with `tar -tzf`; the transport is theirs; neither Tower
  needs to reach the other or Codev Cloud; every refusal happens before any write; copy state has one
  source of truth.
- **Cons:** a large workspace makes a large file; nothing keeps the copy current after export
  (deferred, see #2106 below).
- **Risk:** medium. The security-relevant parts (exclusion, extraction safety) are bounded and
  testable with canaries and crafted archives.

### Approach 2: Tower-to-Tower live transfer over the peer relay

The source Tower streams the folder, rows and conversations to a granted target Tower.

- **Pros:** no file to carry; could keep the copy current (#2106) with the same channel.
- **Cons:** the relay carries 48 KiB text messages at 60/min and no file kind; this needs a new wire
  kind in Spec 1967's contract on both Towers and in the cloud relay; both Towers must be connected
  and granted; a moved secret would travel through the cloud.
- **Risk:** high, and mostly in another subsystem and another team's service.

### Approach 3: Document the by-hand move (a script or a guide)

- **Pros:** no product surface.
- **Cons:** keeps every hazard the issue names — secrets, overwrites, unnoticed duplicate
  architects, crons firing twice — in the person's hands; nothing marks a copy.
- **Risk:** low to build, high to use.

**Recommended: Approach 1.** It is the only one that meets the brief's never-overwrite and
copy-until-cutover requirements with a mechanism Codev controls, without changing the relay's
contract.

### Scope of the four parts

| Part | In this project? | Reason |
|---|---|---|
| **#2102** sign-in before agents | **Yes** (S1–S3) | Without it a headless import's architects start into the sign-in screen and stay there. Small, and the Spec 2041 check already exists. |
| **#2047** first-run screens | **Yes** (F1, F2) | Without it the move's agents wait silently at the trust question. Detection and wording are in scope for every ruling; what Codev may answer is Q1. |
| **#2108** headless connect | **Yes** (H1–H5) | The CLI half, against the agreed contract. Ships before the service: the 404 path keeps today's behaviour. It shares no mechanism with export/import and the move works without it (today's pasted token connects a headless machine), so if the owner wants this project smaller, it is the most separable part. |
| **#2106** keep `codev/state` current until cutover | **No — its own later project** | Its proposed shape is a one-way push over the peer relay, which carries only text messages (48 KiB, 60/min) and has no file kind: it needs a Spec 1967 wire-contract change on both Towers and in the cloud relay, a different subsystem with its own review. The move works without it: the copy's `codev/state` is as of the export, as it was in the by-hand move, and the person refreshes it by hand until #2106 lands. #2106 stays open, with this reason added to it. |

## Design detail

The shapes below are **contracts** the brief asked to be pinned (the table-by-table list, the archive
a person can inspect, the agreed service contract, the state other features read), not an
implementation sketch; code structure and order are the plan's.

### Archive format

One file, default name `<workspace name>-<YYYYMMDD-HHMMSS>.codev-workspace.tar.gz` in the current
directory, mode `0600`. A gzip-compressed POSIX (pax) tar with these top-level entries:

```
manifest.json
rows.json
workspace/…                     the folder's contents, relative to the workspace path
conversations/claude/<folder>/… Claude Code project folders, by their folder name
```

`manifest.json`:

```json
{
  "format": "codev-workspace-export",
  "formatVersion": 1,
  "codevVersion": "4.x.y",
  "exportedAt": "2026-12-08T01:15:00.000Z",
  "platform": "darwin | linux",
  "workspacePath": "/abs/path/to/workspace",
  "workspaceName": "myrepo",
  "source": { "towerId": "… | null", "towerSlug": "… | null", "hostname": "…" },
  "harnessVersions": { "claude": "2.1.339 | null" },
  "includesEnv": false,
  "trust": [{ "harness": "claude", "path": "/abs/path/to/workspace", "trusted": true }],
  "uncompressedBytes": 123456789,
  "checksums": { "rows.json": "sha256:…", "workspace": "sha256:…", "conversations": "sha256:…" },
  "excluded": { "credentialFiles": ["rel/path"], "envFiles": ["rel/path"], "folders": [{"path": "rel", "bytes": 0}], "special": ["rel/path"] },
  "conversations": [{ "harness": "claude", "folder": "-abs-path", "cwd": "/abs/path", "sessions": 3 }],
  "agents": [{ "kind": "architect | builder", "id": "main", "harness": "claude | codex | unknown", "carried": true, "sessions": 1, "reason": null }]
}
```

`source.towerId`/`towerSlug` come from the source's `cloud-config.json` (`tower_id`, `tower_name`)
when it is present and not deregistered; otherwise `null`, and `hostname` alone names the source.
Export reads only those two fields of that file. `checksums.workspace` and `.conversations` are
over the ordered list of (entry path, type, size, sha256) for each part, **computed over the bytes
actually written into the archive**, never over a separate read of the source. An archive is
therefore always self-consistent: a file that changed while a running workspace was exported (X7)
travels as it was read, and import never refuses it for a checksum. `uncompressedBytes` is the sum
of the written entries' sizes.

**The archive is written and read by Codev itself, not by shelling out to a system `tar`.** Copying
a transcript to its last complete line (X7), keeping links as links and skipping FIFOs (X2),
checksumming written bytes (above), and refusing an entry written through an earlier entry's link
(I2) all need per-entry control in both directions. Which tar implementation (a dependency or a
small pax writer and reader) is the plan's choice. Import refuses a
`formatVersion` it does not know, naming the Codev version that made the archive.

### Archive contents

**Workspace folder** — everything under the workspace path except:

- *dependency and build folders*, at any depth, **only when git ignores them** (so a tracked folder of
  that name is never dropped): `node_modules`, `.pnpm-store`, `bower_components`, `.venv`, `venv`,
  `__pycache__`, `.tox`, `.mypy_cache`, `.pytest_cache`, `.ruff_cache`, `dist`, `build`, `out`,
  `.next`, `.nuxt`, `.turbo`, `.cache`, `coverage`, `target`, `.gradle`;
- the credential files and `.env*` under **Never in the archive**;
- `--exclude <pattern>` matches (gitignore-style patterns, relative to the workspace path);
- the output file itself; sockets, FIFOs and devices (named).

A tracked file excluded as a credential is named with a note that git on the copy will show it
deleted.

**Rows** — `rows.json`: `{ "known_workspaces": {…}, "architect": [ … ], "builders": [ … ],
"cron_tasks": [ … ] }`, columns per **Table-by-table**.

**Conversations** — see below.

### Never in the archive

| Excluded | Why | How the test proves it |
|---|---|---|
| Tower state directory: `cloud-config.json` (API key, server URL), `local-key`, `machine-id`, `ide-connection-token`, `ide-server.json`, `global.db*`, `*.tower-owner`, logs, `site-manager/` | Cloud and local credentials and per-machine identity; the Site Manager is machine scope | Canary in each scratch file (X8); export refuses a workspace holding the state dir (X3) |
| Harness homes: `~/.claude.json` (trust, onboarding, account, MCP servers; export reads only the per-path trust booleans of F2, which travel as the manifest's `trust` list, never the file), `~/.claude/.credentials.json`, `~/.claude/settings.json`, `file-history/`, `session-env/`, `shell-snapshots/`, `history.jsonl`, `plugins/`; `~/.codex/` (incl. `auth.json`); any OpenCode or agy home | Sign-in and machine state; only `~/.claude/projects/<folder>` for the workspace's paths is read | Canaries (X8); refusal when the workspace holds a harness home (X3) |
| Workspace `.env` and `.env.*` (unless `--include-env`) | The workspace's secrets | Canary in `.env` and `.env.local` (X8) |
| Workspace credential files, always, at any depth: `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.jks`, `*.keystore`; `id_rsa`, `id_dsa`, `id_ecdsa`, `id_ed25519` and any name starting with those except `*.pub`; `.netrc`, `_netrc`, `.git-credentials`, `.pypirc`; `.npmrc` and `.yarnrc.yml` when they hold `_authToken`, `_auth`, `_password`, `npmAuthToken` or `npmAuthIdent`; `.credentials.json`; `auth.json` inside a `.codex` folder | Files that sign something in; no flag brings them back (only `.env*` has one) | Canary in each pattern (X8) |
| Git remote URLs with userinfo secrets, `http.extraheader` Authorization | Tokens in git config | Export refuses (X3), not strips |

Conversations themselves may contain secrets that appeared in a session; export cannot scrub them.
Its output says the archive is as sensitive as those conversations, and the file is `0600`.

### Table-by-table

Every table in `global.db` (schema version 23), plus this feature's new table:

| Table | Travels? | Columns carried / reason |
|---|---|---|
| `known_workspaces` | **Yes** | `workspace_path`, `name`, `address_name`. `last_launched_at` is set at import. |
| `architect` | **Yes** (except C8's case) | `id`, `session_id`, `cmd`, `started_at`. Runtime `pid`, `port`, `terminal_id` reset (0, 0, NULL). `session_id` is set to NULL for `main`, or a sibling on a harness without the session capability, when its conversation is not carried. |
| `builders` | **Yes** (rows present at export) | All columns except runtime `pid`, `port`, `terminal_id` (reset). `afx workspace stop` deletes builder rows, so a stopped workspace exports none; its worktrees still travel and `afx spawn <id> --resume` or `afx workspace recover` revives them. Export says so. |
| `cron_tasks` | **Yes** (two columns) | `task_name` and `enabled` only — the person's enabled/disabled choice, the one column that changes behaviour. `last_output` and `last_result` are not carried: they are display-only captured command output, which can hold anything a task printed (a token included). `last_run` is not carried: it only stops a second firing inside the same minute, so it carries no catch-up state. `id` is recomputed from the path and name. On the copy, `afx cron list` shows no last result until each task next runs. |
| `terminal_sessions` | **Never** | Live PTY and shellper state (pids, sockets, Windows pipe secrets) of this machine. |
| `site_manager` | **Never** | Machine scope; one per Tower. |
| `peer_settings`, `peer_grants`, `peer_towers`, `peer_tower_names`, `peer_outbox`, `peer_answer_runs`, `peer_accepted`, `peer_records` | **Never** | This Tower's cloud registration, its trust decisions about other Towers, and its message records. Grants are the receiving owner's decision on each Tower. |
| `mailbox` | No | Held mail stays where it was addressed; carrying it would deliver it twice. Export prints how many held messages stay behind. |
| `file_tabs` | No | Dashboard UI state, recreated on use. |
| `utils`, `annotations` | No | Runtime processes (pid, port) of this machine. |
| `owner_input_blocks` | No | This Tower's 25-hour activity record. |
| `_migrations`, `_consolidation` | No | The target database's own bookkeeping. |
| `port_allocations` | No | Legacy, unused since Spec 0098. |
| `workspace_imports` (new) | No | Describes this Tower's import; a later export of the workspace records its own source. |

### Row validation (import)

`rows.json` is untrusted. Import accepts it only when all of these hold; anything else is a refusal
naming the table, row and rule:

- **Shape**: exactly the four keys; each row has exactly the columns **Table-by-table** lists for its
  table — an unknown or missing column is a refusal, not ignored. Every value has its column's type
  (TEXT, INTEGER or NULL where the schema allows NULL). No TEXT value exceeds 64 KiB, except
  `builders.task_text`, which may reach 1 MiB.
- **One workspace**: every `workspace_path` equals the manifest's `workspacePath`, character for
  character, and that path is absolute in the target platform's form.
- **Enums and names**: `builders.status` and `builders.type` are values the schema's CHECKs allow;
  `architect.id` and `builders.id` are valid agent names by the address grammar; `address_name`
  passes the existing address-name rules (Spec 1940); `session_id` is a UUID or NULL.
- **Containment**: each `builders.worktree` lies under the workspace path; each
  `builders.spawned_by_architect`, when set, names an `architect` row in the archive or is NULL.
- **Uniqueness**: no two rows share a primary key; `cron_tasks.task_name` is unique.
- **Derived values are recomputed, not trusted**: `cron_tasks.id` is computed from the path and task
  name; runtime columns are set by import (**Table-by-table**); `imported_from` comes from the
  manifest's `source` and `exportedAt`.
- **Consistency with the files**: an `architect.session_id` that is not NULL has a carried
  transcript of that id in the archive. Otherwise C8 applies: `main`, or a sibling on a harness
  without the session capability, is imported with `session_id` NULL and the output says it starts
  fresh; a session-capable sibling is not imported and the output says how to add it again.

### Data contract (new state)

One migration (schema version 24):

- **New table `workspace_imports`**: `workspace_path TEXT PRIMARY KEY`, `source TEXT NOT NULL`
  (JSON `{towerId, towerSlug, hostname}` from the manifest), `exported_at TEXT NOT NULL`,
  `imported_at TEXT NOT NULL`, `archive_sha256 TEXT NOT NULL`, `conversation_folders TEXT NOT NULL`
  (JSON array of the absolute paths of the conversation folders import created), `trust_offer TEXT`
  (JSON array of the paths the source had trusted, after validation; NULL when there are none),
  `trust_answered_at TEXT` (NULL until the person answers the F2 offer, yes or no), `cutover_at TEXT`
  (NULL until cutover).
- **New nullable column `imported_from TEXT`** on `architect` and `builders`: JSON
  `{towerId, towerSlug, hostname, exportedAt}`; NULL for rows that did not come by import. It stays
  after cutover as the record of where the row came from.

`afx workspace remove` purges the `workspace_imports` row with the workspace's other records.

### Conversations

| Harness | Carried? | Why |
|---|---|---|
| **Claude Code** | **Yes** | Codev resumes it from `session_id` (architects) or the newest transcript (builders). |
| **Codex** | **Not carried** | Codev does not resume Codex conversations; its agents start fresh. Named per agent in export and import output. |
| **OpenCode** | **Not carried** | Builder-only in Codev and never resumed. Named per agent. |
| **Any other harness, custom ones included** | **Not carried** | Only the built-in name `gemini` is retired. A custom harness, under that name or any other, can run agents, and Codev resumes none of them. Named per agent. |

**Rule:** conversations of any harness other than Claude Code are not carried, and each such agent is
named in export and import output.

**Selection rule (Claude Code), per session.** The encoding is lossy (`/x/a.b` and `/x/a-b` share
one folder name; `/x/ws` is a prefix of `/x/ws-other`), so a folder name alone never decides.

1. *Known paths*: the workspace path, each `builders` row's `worktree`, and each directory under
   `<workspace>/.builders/` that is a git worktree. Resume on the source accepts both
   `encode(path)` and `encode(realpath(path))`; X3 has already refused a known path whose real path
   differs from it, so for every exported path the two are the same folder.
2. *Candidate folders*: `~/.claude/projects/<encode(p)>` for each known path `p` (by Codev's own
   encoding function, shared with resume), and every folder whose name starts with
   `encode(workspace path)` followed by `-` (agents started in a subfolder; hashed
   over-200-character names land here too).
3. *Sessions*: in each candidate folder, a `<session>.jsonl` travels — with its `<session>/` folder —
   only when every record in it that carries a `cwd` names the same path, and that path is a known
   path or lies under the workspace path. A transcript with no `cwd`, an unreadable or malformed
   one, or one naming more than one `cwd` is **not carried** (fail closed) and counted in the output.
4. *Other content of a folder* (for example Claude Code's per-project `memory/`) travels only when
   the folder is `encode(p)` for a known path and every transcript in it passed step 3 for that
   same path — the folder is then unambiguously this workspace's. Otherwise it stays, and the output
   names it.

Import writes each carried file under the target's `~/.claude/projects/` by the same folder and file
name (the path is the same, so the name is the same).

**Which harness an agent ran under.** For an architect, export reads it from the row's `cmd` with
Codev's existing harness resolution. `builders` has no harness column and the harness is chosen at
each spawn, so for a builder export reports what it found — `carried (N sessions)` when Claude Code
transcripts for its worktree passed selection, otherwise `no conversation found for this worktree`
— and records `harness: "unknown"` unless sessions were found.

### Copy state and cutover

- **Copy**: a `workspace_imports` row with `cutover_at` NULL. It drives C1–C5.
- **Labels** (C1) read the row and print `copy of <tower> · not cut over`, where `<tower>` is the
  source's `towerSlug`, or `<hostname> (not connected to Codev Cloud)` when the slug is null. The
  `--json` and API field is `copyOf: { towerId, towerSlug, hostname, exportedAt } | null` (null for a
  workspace that is not a copy); its type lives in `codev-types`.
- **Cron hold** (C2): the scheduler skips a copy's tasks, `@startup` included.
- **First message** (C3): one held mailbox row per imported architect (reason `no-live-pty`),
  queued in the import transaction; it drains through the gate when that architect's terminal
  registers. A session task due in the moment between the architect's start and its first clear
  prompt can fire once before the message is read; the message says so.
- **Cutover** (C6, L1): `afx workspace cutover` on the copy sets `cutover_at`, releases the cron
  hold, tells the copy's architects, and prints how to stop the original. It never acts on the
  original.

### Later: the original and the copy working together

The owner's direction (main-152) is that the original and the copy may later work together, perhaps
with two architects and one of them, maybe the first, taking the lead. **Nothing here is built for
it, and no behaviour changes for it.** The design must simply not rule it out.

**What already serves it.**
- Each imported row's `imported_from`, and the workspace's `workspace_imports.source`, name the
  original's Tower (id, slug, hostname). The copy label shows it. The copy always knows which side
  is the original, which is the "first one".
- Mail between Towers exists (Spec 1967): `afx send afx://<tower>/<workspace>:architect`. Since the
  path, and so usually the workspace's address, is the same on both sides, each side can address the
  other's front door. Grants stay each owner's decision.
- Nothing expires a copy. A copy that is never cut over stays a labelled copy indefinitely.

**Where this design assumes the copy is only a rehearsal that ends in a cutover.**

| Assumption | Hard block or default? | How it could change later |
|---|---|---|
| **Cron hold** while a copy (C2) | Default | One check of copy state in the scheduler. A later setting could pick, per task, which side fires it. Both sides firing every task is what the hold prevents. |
| **The copy's first message** (C3): "you are a copy; the original may still be live; cancel inherited scheduled tasks" | Default | It is text queued once at import. A later mode could word it as a partner's introduction. The scheduled-task part stays true in any mode. |
| **Refusal to export a copy** (X3) | Default | It exists to prevent chains of copies whose lineage the manifest's single `source` cannot record. Lifting it later is additive (a lineage list in the manifest). |
| **Send refusal** to a stopped imported builder (C5) | Default | It is scoped to copy state and is one branch in the send path. A later setting could hold the mail, or forward it to the original over the relay. |
| **Label wording** `copy of <tower> · not cut over` (C1) | Default | Wording read from `workspace_imports`. A later mode would add a state column there (additive) and word it differently. |
| **Cutover is one-way** (`cutover_at`, C6) | Default | Working together means not cutting over. Nothing forces a cutover, and a later state can be added beside `cutover_at` without changing it. |
| **The original does not know a copy exists** (export writes nothing on the source, X6) | Default, deliberately | For the original to lead, it must learn of its copies. A later step can add that without changing export's read-only property: the copy announcing itself over the relay, or a record the person chooses to keep. |
| **No refresh of a copy** (import never overwrites, I4) | Not a block for this direction | Keeping a working copy current is #2106's later project (state sync), not a re-import. |
| **Builder conflict warning** on resuming an imported builder (C4) | Default | Working together would assign each builder to one side. The warning is only output. |

None of these is a hard block that would be costly to undo. Each is a check of copy state, a piece
of text, or an additive schema change.

### Headless connect contract

Agreed by the service side on 2026-12-08 (relayed by the architect). The architect is told before
this spec changes any field.

1. **Start** — `POST {server}/api/towers/register/device`, body `{ "name": string }` (the name the
   CLI will register; shown on the approval page).
   - `200 { deviceCode, userCode, verificationUri, verificationUriComplete, expiresIn, interval }`,
     with `expiresIn` 900 and `interval` 5. `userCode` is 8 letters from `BCDFGHJKLMNPQRSTVWXZ`,
     sent and printed as `XXXX-XXXX`, exactly as sent. `verificationUri` is `{server}/towers/connect`;
     `verificationUriComplete` is the same with `?code=XXXX-XXXX` (it only fills the box; nothing is
     approved without the person's press).
   - `400 { error: "invalid_request" }` for a missing or bad name (empty after trim, or over 64
     characters): stop. The CLI checks those two rules before calling.
   - `429` with `Retry-After`: stop and say when to try again.
   - `404`: the service does not offer device sign-in (H4).
2. **Show** — the CLI prints `Open <verificationUri> on any device and enter the code: <userCode>`
   and `Or open: <verificationUriComplete>`. It never prints or logs `deviceCode`.
3. **Poll** — `POST {server}/api/towers/register/device/token`, body `{ "deviceCode": string }`,
   every `interval` seconds, until `expiresIn` elapses:
   - `200 { token }` — the same single-use registration token the browser callback carries today;
     it lives 10 minutes from this answer.
   - `400 { error: "authorization_pending" }` — keep polling.
   - `400 { error: "slow_down" }` — add 5 s to the interval.
   - `429` with `Retry-After` — wait that long, then treat as `slow_down`.
   - `400 { error: "access_denied" }` — stop: the connection was refused on the page.
   - `400 { error: "expired_token" }` — stop: the code lapsed, was used, or is unknown; start again.
     If an earlier `200` was lost, this is what follows; the CLI says plainly that nothing was
     registered, since no redeem happened.
   Answers are `no-store`.
4. **Redeem** — today's `POST {server}/api/towers/register/redeem {token, name, machineId, claimSlug?}`
   and `cloud-config.json` write, unchanged. With `--reauth` the name is the saved
   `display_name ?? tower_name` (no prompt); `reauth` is not sent in step 1.

Selection: `--headless` forces this flow; it is chosen automatically on Linux with neither
`DISPLAY` nor `WAYLAND_DISPLAY`, or when `SSH_CONNECTION` or `SSH_TTY` is set; `--no-headless`
forces the browser flow. The browser flow and its pasted-token prompt are unchanged (H5), except
that when it runs as the 404 fallback of an auto-chosen headless flow the paste prompt is shown at
once, since no callback can arrive. Ctrl-C at any point registers nothing.

## Open Questions

### Critical (for the owner, at spec-approval)

**Q1 — May Codev set a harness's trust and onboarding flags for the person?** On a fresh machine
Claude Code stops each unwatched agent at onboarding/theme, the folder-trust question (workspace,
each worktree, the Site Manager's home), the bypass-permissions warning and one-time notices.
Writing a trust flag for the person was refused once on security grounds (#1620): trusting a folder
is what lets that folder's `.claude/settings.json` hooks and `.mcp.json` servers run.

| Option | What Codev does | Risks |
|---|---|---|
| **T1 — Never write; name and wait** | Detects and names each screen (F1). Import and `afx workspace start` list the folders that will ask and how to answer (attach to the agent's terminal, or run `claude` once in each folder). | A headless machine stays stuck until a person attaches. No new security surface. |
| **T2 — Documented mechanisms only** | Uses a harness's documented non-interactive way to accept a screen, where one exists; otherwise T1. | For Claude Code there may be none for folder trust (to be verified in the plan); then T2 behaves as T1. Low risk. |
| **T3 — Write private flags, by explicit opt-in** | A command the person runs (e.g. `afx machine prepare`) lists each flag and each folder Tower launches agents in, asks once, and writes the harness's private state (for Claude Code, entries in `~/.claude.json`). It refuses a folder holding project-level MCP or hook config (#1620's refusal rule). | Pre-trusting an imported folder lets its hooks and MCP servers run without a person seeing the question. Undocumented private-state formats break silently when the harness changes. Reverses #1620's precedent. |
| **T4 — Carry the person's own decisions** | Export records, per carried path, only whether the source harness had trusted it; import shows the list and asks once on a terminal to re-apply those decisions for those exact paths. Never in non-interactive use. | Same private-state write as T3, limited to decisions the person already made on the source; export reads `~/.claude.json` (reading only those booleans). |

**Ruled 2026-12-08 04:07 UTC by the owner: T4** ("RULED main-151: carry"), with T1's naming as the
base everywhere. It is written into F2. Risks he accepted, and what limits them:

- **Claude Code's private file format.** `projects["<path>"].hasTrustDialogAccepted` in
  `~/.claude.json` is undocumented and can change without notice. Import writes only that key, and
  only after a yes. It refuses a file whose shape it does not recognise, and reads the value back to
  report a write that did not hold. A format change therefore shows up as "not re-applied", and the
  agents fall back to asking on their screens (T1).
- **An altered archive would arrive pre-trusted.** The archive is not signed, so import cannot tell
  a genuine archive from one whose trust list or folder content was changed: checksums catch
  corruption, not tampering. Trusting a folder lets its `.mcp.json` servers and `.claude/` hooks
  run. What import checks before it offers: the list's shape and that every path is a known path of
  this archive (otherwise it refuses the whole import); that it is on a terminal; and it puts in
  front of the person, per path, the MCP servers and hook commands that trusting will let run. The
  default answer is No. Nothing is applied without the person's yes.

**Q2 — Which side is live, before and at cutover, and what happens to the other?** Codev on one
machine cannot see the other machine's agents except over the peer relay, so whichever option is
ruled, the guarantee against "two live architects unnoticed" is labelling and messages, unless the
option acts on the original's side.

| Option | Before cutover | At cutover | Risks |
|---|---|---|---|
| **L1 — Original live; copy rehearses** (the issue's shape) | The copy's architects run, labelled as copies; its crons are held. | `afx workspace cutover` on the copy clears the label and releases crons; it prints the commands to stop the original on its machine. Codev never touches the original. | The original keeps running if the person forgets to stop it. |
| **L2 — Original live; copy inert** | `afx workspace start` on a copy starts nothing and says why; import only stages. | Cutover on the copy makes it startable and releases crons. | No way to prove the copy resumes before committing to it. |
| **L3 — Export as a move: the original retires** | `afx workspace export --move` marks the source workspace retired: stops its architects, holds its crons, and answers sends with the copy's location. The copy is live on import; no cutover step. | — | The original stops before the copy is proven; a failed import leaves nothing live until the person un-retires the original. Adds a source-side state. |
| **L4 — Retire then cut over, both by the person** | As L1. | `afx workspace retire` on the original's machine (stop agents, hold crons, point sends at the copy), then `afx workspace cutover` on the copy, which reminds if the first was not done. | Two steps; a dead original machine cannot run the first (needs a `--original-unreachable` path). |

**Ruled 2026-12-08 04:09 UTC by the owner: L1** ("RULED main-152: rehearse"), written into C6. He
added: "The idea is that they work together in future. I would love to experiment with dual
architects with one architect (the first one?) taking the lead." That is a direction for later, not
scope here; **Later: the original and the copy working together** records what this design already
gives it and where it assumes a rehearsal.

### Important (shape the design; decided here, open to the gate)

- **Import needs Tower running.** Rows go through Tower in one transaction (as removal's purge
  does), so Tower's in-memory state and its cron scheduler see a consistent copy. On a fresh machine
  Tower is running anyway.
- **A copy cannot be exported** until it is cut over (X3), so chains of copies do not arise.
- **A rehearsal is discarded with `afx workspace remove`** (C7), which then allows a fresh import of
  a newer export at the same path.

### Nice-to-know

- Whether to compress with something faster than gzip for very large workspaces. gzip keeps the file
  inspectable with standard `tar`.
- Whether `afx workspace export --list` (print what would travel, write nothing) is worth adding;
  import's `--dry-run` covers the receiving side.

## Test Scenarios

**E2E-1 (no second machine)** — two scratch environments, A and B, each with its own Tower state
directory (`CODEV_AGENT_FARM_DIR`), home directory (so `~/.claude/projects` is scratch), Tower port
and stub harness CLIs (Tower's existing harness-stub seam). The workspace path is a fresh random
directory under one root shared by A and B (so concurrent runs never collide), outside the OS temp
directory's test-artifact rule or under the existing test seam for it, and real-pathed before
expected folder names are computed (macOS's `/tmp` → `/private/tmp` would otherwise trip X3).

1. In A: create a git workspace with a builder worktree, `.af-cron/` task, `codev/state/` file,
   `.env`, a `*.pem`, `node_modules/` (gitignored); register it with Tower A; write an `architect`
   row with a `session_id` and a synthetic transcript for it under A's
   `~/.claude/projects/<encoded>/`; plant canaries in A's state directory and harness home.
2. `afx workspace export` → archive. Assert X2, X4, X5, X6, X8 on it.
3. Remove the workspace folder from disk (the path must be free for B).
4. In B: `afx workspace import --dry-run` → no writes; `afx workspace import` → I5 state; the
   transcript is at B's `~/.claude/projects/<encoded>/`; `workspace_imports` row present.
5. Start Tower B's workspace: the architect launch carries `--resume <session_id>`; the `architect`
   row's `session_id` is unchanged; the first message is queued for it; the cron task is held;
   `afx workspace list --json` shows `copyOf`.
6. `afx send <builder>` → C5 refusal. `afx workspace cutover --yes` → the label clears and the cron
   task is no longer held.

**Export** — each exclusion and each refusal (X2, X3); a tracked folder named `build` is kept; a
symlink to outside the workspace travels as a link; a FIFO is skipped and named; a `.jsonl` with a
partial last line; a running workspace; the `/x/ws` vs `/x/ws-other` prefix pair; a hashed
(>200-character) folder name; an architect on Codex is `not carried` and its `session_id` is NULL in
`rows.json`; a stopped workspace with no builder rows says so.

**Import** — crafted archives: absolute entry, `..` entry, entry through an earlier symlink, hard
link, device file, bad checksum, unknown `formatVersion`, Windows `workspacePath`, `uncompressedBytes`
not matching the entries; crafted rows, one per **Row validation** rule (unknown column, a builder
`worktree` outside the workspace, a second `workspace_path`, an out-of-enum `status`, an oversized
value, a `session_id` with no carried transcript); each never-overwrite
item (I4) one at a time and all at once with `--dry-run`; address name taken; insufficient disk
space; an injected failure after the folder is written (I6 removes exactly what was written); two
imports of one archive at once (the second refuses at the path).

**Copy** — labels in each surface (C1); cron and `@startup` held, released at cutover (C2); first
message text with and without a carried conversation (C3); `afx spawn --resume` warning on a copy
(C4); send refusal for an imported stopped builder and unchanged behaviour for a local one (C5);
cutover refusals (not a copy; no `--yes` off a terminal) (C6); remove of a copy deletes exactly the
recorded conversation folders, and remove after cutover keeps them (C7); a session-capable sibling
architect with no carried transcript is not imported and named, while `main` is imported with a NULL
`session_id` (C8); import refuses when a builder worktree's conversation folder already exists on the
target (I4).

**Sign-in** — signed out: Site Manager and architect not started, wording and command in each surface;
the check flips to signed in: started within 60 s; an agent on a recorded sign-in screen is
restarted; unknown sign-in starts as today; `afx spawn` refusal (S1–S3).

**First-run screens** — each recorded Claude Code screen drives its wording in each surface; an
unknown screen keeps today's wording; the page header at 360 px (F1).

**Trust (T4)** — the tests listed under F2, plus an archive whose `trust` list names a path outside
the archive's known paths (import refused) and one whose folder carries an `.mcp.json` and a hook
(both shown in the offer).

**Headless connect** — against a stub service: the happy path; every answer and status in the
contract; auto-selection by environment; `--no-headless`; `--name`; `--reauth`; 404 with and without
`--headless`; Ctrl-C; output and log capture never contain `deviceCode` or the token (H1–H5).

**Windows** — export, import and cutover exit at once with the message (E2).

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| A secret travels in the archive | Medium | High | Fixed deny list, refusal (not stripping) for git-config tokens, refusal when the workspace holds a home or state directory, canary test over the decompressed bytes (X8); conversations named as sensitive. |
| A crafted archive writes outside the workspace | Low | High | Every entry validated before any write; no absolute, `..`, hard-link, device or through-symlink entries (I2); crafted-archive tests. |
| A crafted `rows.json` points Tower at paths outside the workspace or injects bad state | Low | High | **Row validation** (I2a): exact columns, types, sizes, enums, containment, recomputed derived values. |
| Another path's conversations travel because Claude Code's folder names collide | Low | Medium | Per-session selection by recorded `cwd`, fail-closed on missing or mixed `cwd` (X5). |
| Two live architects of one name go unnoticed | Medium | Medium | Copy labels in every surface (C1), first message (C3). At cutover (L1, accepted by the owner) Codev does not stop the original: the prompt, the printed command and the architects' message all say the person must stop it (C6). |
| Crons fire on both machines | High without the hold | High | Cron hold keyed on copy state, written in the same transaction as the workspace row (C2). |
| A re-applied trust decision lets an imported folder's MCP servers or hooks run (T4, accepted by the owner) | Low | High | Offered only on a terminal, default No, never by flag; the list is validated against the archive's known paths; each path's MCP servers and hook commands are shown before the question (F2). An unsigned archive cannot be proven genuine, and the spec says so. |
| Claude Code changes `~/.claude.json`'s format (T4, accepted) | Medium | Low | Only one key is written; an unrecognised shape is not written; the value is read back; on failure the agents ask on their screens (F1). |
| Session-scoped tasks fire once before the first message is read | Low | Low–Medium | Message queued before start; the message and import output say so; the mechanism is the harness's. |
| Claude Code changes its folder encoding or transcript format | Low | Medium | One encoding function shared with resume; `cwd` confirmation for candidates; versions recorded and printed. |
| Import fails part-way and leaves debris | Low | Medium | Validate-then-write order, rows last in one transaction, removal of exactly what was written (I6). A killed process can still leave files; the next import's refusal names them. |
| The service's device endpoints are not live when this ships | High at first | Low | 404 path keeps today's flow (H4), tested. |
| Device-code phishing: a person is talked into entering someone else's code, registering that machine to their account | Low | Medium | The approval page shows the requested Tower name (step 1 sends it); codes live 15 minutes; the person's press is required (service side). |
| Sign-in check reports wrongly and holds a working agent back | Low | Medium | Only an explicit **signed out** holds; unknown starts as today (S1). |
| Exporting a running workspace catches files mid-write | Medium | Low | Transcripts cut at the last complete line (X7); git data is copied as files, and the person can re-export a quiet workspace. |

## Out of scope

- Rewriting paths (a different absolute path on the new machine). Worktree links, transcripts, Tower
  rows and symlinks all hold absolute paths; rewriting them safely is not shown here.
- Making the machine; moving the archive between machines; databases of the workspace's own app.
- Keeping `codev/state` current on the copy (#2106, its own later project — see **Scope of the four
  parts**).
- Carrying conversations of any harness other than Claude Code (Codex, OpenCode, custom harnesses),
  the Site Manager, held mail, or peer grants; carrying onboarding, theme, bypass-permissions or
  sign-in state, or any harness's trust other than Claude Code's per-path decision (F2).
- Windows support for export, import and cutover.
- The service's half of the device-code flow (built elsewhere against the contract above).

## References

- Issue #2104 and the architect's brief comment on it (2026-12-08).
- #2102 (sign-in before agents), #2047 and its newest comment (first-run screens), #2108 (headless
  connect), #2106 (state sync), #1723 newest comment (send to a stopped builder), #1620 (trust
  pre-write refused on security grounds), #2103 (gate does not name the dialog).
- Spec 755 / Bugfix #826 / Issue #832 (architect rows and `session_id`), Issue #1118 (global.db
  consolidation), Spec 1313 (mailbox-first delivery), Spec 1940 (address names), Spec 1967 (peer
  relay), Spec 2041 (Site Manager, harness checks, `afx workspace remove`), Spec 0097 (cloud tower
  client, paste fallback), Spec 399 (cron).
- RFC 8628 (OAuth 2.0 Device Authorization Grant), the shape the headless contract follows.
