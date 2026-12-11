# spir-2178 thread: named agent profiles

## 2026-12-10, specify

Brief from architect main: write the spec, stop at spec-approval; read every start path in the code;
measure harnesses without launching them (never run codex, never touch a live agy, never /model).

What the code says (the findings the spec is built on):

- `--architect-cmd` never reaches an architect Tower starts: Tower's three architect launch paths read
  only `TOWER_ARCHITECT_CMD` and `shell.architect`. The flag reaches `afx architect` (no Tower) only.
- Every architect relaunch path (crash relaunch, clean-exit rerun, Tower-restart re-bake, sibling
  recreation) re-reads the CURRENT workspace config. The architect row's `cmd` is written, never read.
- A builder's command is baked into `.builder-start.sh`; `afx spawn --resume` rebuilds it from current config.
- `afx workspace stop` deletes every builder row of the workspace (`clearRuntime`), so a builder's
  choice cannot live on its row; it goes in the worktree (`.builder-launch.json`) instead.
- agy has a screen profile but no launch support: `agy` falls to Claude's harness (#1062's class).
  On this machine only claude (2.1.341) and codex (0.167.0, read from disk) can be driven both ways;
  opencode is builder-only with no screen profile; gemini is retired.
- The web dashboard has no control that starts an agent; VS Code has Spawn Builder and Add Architect.

Open with the architect: the done-when's "architect on a third harness" cannot run here (no third
drivable harness); the spec uses a third profile and names agy launch support as a follow-on.

## 2026-12-10, spec review and gate

Review ran once (codex, claude), after the load dropped below 18. Both REQUEST_CHANGES, both answered in
`2178-specify-iter1-rebuttals.md`. Changes: a profile's command is argv in both roles (Codev quotes it into
the builder script), the record keeps arrays as JSON in a new `command` column; the sign-in gate checks each
agent on its own harness; `TOWER_ARCHITECT_CMD` stays a per-launch stub for default architects;
`workspace start --profile` replaces main's surviving record; `--shell` excluded; `afx profiles --json` shape
fixed; R9 reworded to what is true; the VS Code pick gets a modal for `choose: person` and the relay cannot
choose. Kept: R4f refuses a profile Codev cannot deliver to (the issue asks for it; the default path still
warns), the one-off `--cmd` (the issue asks for it), and the VS Code pick.
Stopped at spec-approval. Critical question for the person: third harness vs third profile in the done-when.

## 2026-12-10, architect correction: agy is the third harness

Architect main corrected finding 4: an agy architect runs on this machine today, through a CUSTOM HARNESS
(shell.architectHarness = agy plus a harness.agy block; the person restores the config right after
add-architect). Read in the code, launching nothing: buildCustomHarnessProvider hands agy only roleArgs (no
session, reporter or context reset); mail delivers on agy's screen profile. After the restore, a Tower
restart re-arms its restart as claude, a clean exit reruns agy with Claude's flags, and the next workspace
start PRUNES the sibling row (siblingRegistrationIsLive judges by the workspace's harness, which has sessions,
and an agy architect has no conversation id). Spec revised: owner's story is the motivating example; R4f
judges a custom harness by its program; R4g applies only when both names identify different harnesses; the
liveness check reads the recorded harness; custom-harness relaunch = fresh conversation, removed block = stop;
R3 justifies the one-off flag; R13 gets the agy worked example; done-when keeps the third harness (agy, run by
the owner at verify, stand-in program in the suites). Critical question gone. Load rule is now 30.

## 2026-12-10, at the gate

Spec gate is before the owner as decision main-197 (approve / profiles need his word unless marked / revise).
Notes for the plan from main: (1) the migration is v29 or later (PR 2172 takes v28); read the number from main
then. (2) The docs' agy harness block is NOT taken from the workspace that uses it (private); main asks the owner
for the block at that step. R13's "taken from the form that works today" means: the block the owner supplies.

## 2026-12-10, plan

Spec approved by the owner (main-197, relayed by main); I ran porch approve. Plan written after re-reading
every launch path named in the spec. Eight phases, in dependency order: (1) profiles config, one resolver
for R1-R4, `afx profiles`; (2) architect record columns (migration v29 or later, read from origin/main at that
phase), atomic with the row, carried by export/import; (3) every Tower architect launch and relaunch from the
record (one resolver replaces four duplicated command blocks; per-architect harness for liveness, sign-in
and mail); (4) choosing an architect profile (flags, routes, Tower-side R4, R11 by liveness schemaVersion,
held starts keep the choice); (5) builders (`.builder-launch.json`, words quoted only when needed, resume,
refresh, sign-in, mail); (6) display (status, overview, VS Code, dashboard, Playwright, the done-when composite
on stand-ins); (7) VS Code picks; (8) docs, with the agy block asked of the architect at that step.
Decisions named in the plan for the gate: unrecorded = profile NULL, a default naming no harness records
harness null and resolves as today (keeps #1062/R10 and the Unchanged criterion); relaunch factories capture
the record at build; Tower resolves architect choices, spawn resolves builder choices.
Test safety: stand-ins named agy/codex/claude by absolute path, a guarded PATH in every e2e, never the real
programs. Existing tower-utils/tower-instances/MM suites stay unedited (new params optional).

Plan review (one round): codex REQUEST_CHANGES, claude COMMENT; claims checked against the code, all held.
Changed: a default record with no harness resolves from its recorded command alone (never current
shell.*Harness); one representation table (profile NULL = unrecorded); R11 probe for any --profile incl.
default and --cmd; agy block asked for at the start of Phase 1, Phase 8 blocks without it; Phase 5 depends on
3; launch-script functions keep their params with an optional trailing launch (six test files call them);
unreadable record refuses / no auto-restart, never default; export/import C8 reads the recorded harness, export
writes the columns only for profile/one-off records; record mail tier sits after the detect guard (opencode
stays held); overview cost measured as a read count, no timing benchmark, no cache.

## 2026-12-10, implement: Phase 1 (launch_profiles)

Plan approved by the owner (main-207); I ran porch approve. Worktree had no node_modules: installed from the
lockfile (all from the local pnpm store, nothing downloaded). Phase 1 delivered: `profiles` in config (whole
replacement per name, null removes, each layer validated as read so errors name the file),
`utils/launch-profiles.ts` (validation, default record, providerForRecord, resolver for R3/R4 a-h,
describeLaunch for R9), `afx profiles [--json]`, `LaunchProfileListing` in codev-types, OpenCode marked
builder-only through a new `serves` capability on HarnessProvider, configuredMailNotices split per role so
`afx profiles` and doctor say the same thing. Build and full unit suite green (14,204 passed).

## 2026-12-10, implement: Phase 2 (architect_record_storage)

Migration number: origin/main still at v27, PR #2172 (conversation view) open with v28. The plan said v29, but
peer-storage-migration.test.ts requires markers 2..GLOBAL_CURRENT_VERSION with no gap, and a gap would also
stamp 28 on fresh installs and later skip #2172's step. Built as v28 (next free on main), gated on column
presence so it can move; the architect agreed (main, 19:46 UTC): whichever PR merges second renumbers, and the
PR body says which number and why. The new tests read `AGENT_LAUNCH_SCHEMA_VERSION`, so a renumber edits only
migrations.ts, schema comments and the version-pin tests. Plan undercounted the version-pin tests: besides
send-architect-identity, the v22/v23/v25/v26 migration tests and peer-storage's exact log lists needed the
same one-line bump (architect accepted that in words).

Delivered: three nullable columns on `architect`; `ArchitectState.launch` (record, or `{ unreadable }`, absent
when unrecorded) parsed by one shared reader in launch-profiles.ts (`checkedLaunchRecord` / `storedLaunchOf`,
which Phase 5's .builder-launch.json can reuse); `upsertArchitectRow` writes the record in the row's own
statement and leaves it alone otherwise (including writing back an unreadable one). Export carries the columns
only for profile/one-off records, refuses a workspace with an unreadable record (with the other cheap
refusals), and C8 reads the recorded harness first on both export and import. Import validates the columns
(all three or none, a record Codev writes, never a default, printable names; new RowRule `launch-record`).
Adjacent: the import CLI's sign-in list now names a carried record's harness, not only the cmd's.

## 2026-12-10, implement: Phase 3 (architect_relaunch_from_record)

Context refreshed at the phase boundary; re-oriented from the state file. One resolver now sits behind
every Tower architect launch: `servers/architect-launch.ts` `architectLaunchFor(workspace, name, {mode})`
reads the row's record (else the current default, with R6's notice for an older row), applies
`TOWER_ARCHITECT_CMD` only to a `default` record (harness resolved from the stub as today, never
recorded), and resolves the provider from the record, reading only the custom `harness` block again. The
four duplicated command blocks in tower-instances/tower-terminals are gone. The tower-utils factories take
an optional `launch`; without it they behave as before (tower-utils/tower-instances/MM/afx architect tests
pass unedited).

Decisions inside the plan's latitude:
- A removed custom block (or retired harness) stops a crash relaunch outright. `CrashRelaunch.next` gained a
  `{ stop, reason }` answer in session-manager (the clean-exit stop gained an optional reason too), because
  "relaunch with the args as they stand" would still run the command.
- The reconnect re-bake takes the launch as a thunk, resolved inside `buildArchitectReconnectRestartOptions`:
  any failure (unreadable record or row, harness gone, config unloadable) configures no auto-restart.
- A row read that throws at a start launches the default without writing a record, so a transient read
  error can never overwrite a recorded profile.
- An unrecorded sibling's liveness is still judged by the workspace harness (it starts on the default); a
  recorded one by its own; a record that cannot run keeps the row (addArchitect then refuses with the reason).
- Mail: `recordedHarness` tier after the running command and its #1475 guard, before script and config.

One existing fixture edited: tower-terminals.test.ts's db mock gained `getDb` (no rows). Those four tests had
passed only because the row read threw and the old code degraded to a plain-command restart; the approved
plan makes a failed read configure no auto-restart. Assertions unchanged.

## 2026-12-10, implement: Phase 4 (architect_profile_choice)

Context refreshed at the boundary; re-oriented from the state file. `afx workspace start` and
`afx workspace add-architect` take `--profile`, `--cmd` + `--harness` and the person's flag. The CLI turns
the flags into a `LaunchChoiceRequest` (`utils/architect-launch-flags.ts`; `--profile` with `--cmd`, an unpaired
`--cmd`/`--harness`, a `$`/backtick word and the global `--architect-cmd` are refused before Tower is asked),
then confirms by the liveness route's `schemaVersion` that Tower has this spec's migration (R11), then sends
`launch` / `mainLaunch`. Tower parses the field for shape only (`chosenLaunchOf`) and `architectLaunchFor` runs
the one resolver (R3, R4 a-h, Tower's PATH for h) before any terminal, row or hold; a refusal is
`ArchitectLaunchRefusedError` with R4's message.

Decisions inside the plan's latitude:
- A choice replaces an unreadable record (that refusal's own remedy is "choose again").
- "Harness differs" is judged by the harness name each record runs on (`runsOnHarness`: recorded name, else
  what the default's command resolves to); an unrecorded row counts as the default it ran, an unreadable one
  as unknown (fresh). On a change the stored conversation id is not offered to the new harness, so the row
  takes the new id (or none) in the same write; the start says so. Tested where it matters: a codex row's id
  that a Claude store would accept is not resumed by Claude.
- `main`'s not-the-default line is printed only for a start from the row (not for an explicit choice), and
  compares profile, command text and harness with the current default record.
- The routes keep the old call shape (`addArchitect(ws, name)`, `launchInstance(ws)`) when no choice is sent,
  so the existing tower-routes assertions stand unedited.
- The held start's closure carries the choice and re-checks it when released.

Docs note for Phase 8: agent-farm.md (both trees), INSTALL.md and arch.md still show
`afx workspace start --architect-cmd …`, which is now refused, naming `--cmd`.

**Phase 4: an architect reconnected by a Tower restart could not be stopped (on this branch's base).** The new Tower e2e found strays after a passing run, then failed once it asserted one `design` at a time: after a Tower restart, `afx workspace stop` ended `design`'s child and SessionManager relaunched it 2 s later, unregistered. Cause: a reconnected session is held under its terminal id, while every stop asked SessionManager for it by the shellper session id. I wrote a two-line fix and told the architect, wrongly saying main's #2176 fix only reported the leftover. The architect corrected me: main already removed this cause in #2176 (merge 80787c514), where `SessionManager.killSession` resolves a session by its map key or its shellper session id (`resolveSessionKey`). I had read main's `endTerminal`, not `killSession`. Dropped my change; merging origin/main and running the e2e on the merged tree. Its assertions (one `design` at a time, nothing relaunched after a stop) stay in the PR as a test main lacks. Lesson: before calling a bug "still on main", read main's version of every function on the path, not just the caller.

## 2026-12-10, implement: Phase 5 (builder_profiles)

Context refreshed at the boundary; re-oriented from the state file. `afx spawn` takes `--profile`,
`--cmd` + `--harness` and the person's flag in every mode that makes a worktree (issue, `--task`,
`--protocol`, `--worktree`). The flags go through the same parser as the architect commands
(`launchRequestOf`, split out of `architectLaunchRequest`), and the launch is resolved by the one
resolver before dispatch, on this CLI's `PATH`, so an R4 refusal leaves no worktree, porch project,
row or terminal. Every builder start writes `.builder-launch.json` (temp file + rename) before its
launch script; `--resume` (so `workspace recover`) reads it, never current config.

Decisions inside the plan's latitude:
- The global `--builder-cmd` is a choice too: the default on another command, recorded as `default`
  with that command. On `--resume` it replaces the record like `--profile`.
- A fresh default spawn now resolves its harness before dispatch, so an unknown `shell.builderHarness`
  fails before the worktree exists (it used to fail after). A retired one still throws as before.
- `--shell` with any choosing flag (incl. the person's flag alone) is refused: no worktree to record in.
- A resume onto another harness skips the conversation lookup and starts fresh with the resume notice;
  "another harness" is `runsOnHarness`, as for architects; an unrecorded worktree counts as the default.
- A builder's default harness is detected from its command after env expansion (as `afx spawn` always
  did); an architect's stays unexpanded (as Tower runs it). Changed in `defaultHarnessName`.
- The default's script command is `expandEnvVars(recorded text)`. For a `--builder-cmd` holding `$` in
  single quotes, Node now expands it where bash would not have; elsewhere identical.
- Mail tier for builders: the record's program first (it stands in for the running command, which is
  bash), then its harness, as R4f judges at the start.
- `afx refresh`: record first, then script; a record that exists but cannot be read aborts naming it.

Fixture change: `bugfix-2101-resume-without-forge.test.ts` faked the conversation a resume finds by
mocking `getBuilderHarness`, which spawn no longer calls; the fake moved to `resolveHarness` (the seam
a resume's provider now comes through). Assertions unchanged. `spec-2104-resume-warning.test.ts` had
the same fake and got the same move (found by porch's full-suite check).

Flaky (not this branch's): `spec-1647-posix-script-exec.test.ts` "a timeout signals the script
itself" failed once in the full suite; 3/3 alone. The architect: known, issue 2207 (on macOS a
freshly written script's first run takes 1 to 2 s, the test's limit is 1500 ms); name it in the PR.
The first tests check also hit porch's 900 s limit at load ~22 (other workspaces' builders).

Tests: spec-2178-spawn-flags (24), -command-words (3), -builder-resume (24), all mutation-checked
(12 mutations, each caught); the Tower e2e gained three builder cases.

## Phase 6 (status_and_views), 2026-12-10

Every agent now says what it was started on, from one wire shape (`AgentLaunchFields` in
codev-types: `profile`, `harness`, `launchUnreadable`) and one label function (`launchLabel` in the
sdk's builder-helpers), which `afx status`, VS Code and the web dashboard all call.

- Tower: `liveArchitects` (so `/api/state`, the overview and the machine read) and the workspace's
  architect terminals both take their fields from `architectLaunchFields` (architect-launch.ts): one
  read of the workspace's rows per call. Builders get theirs in `listDiscoveredBuilders`, one record
  file read per listed builder (`builderLaunchFields`).
- A record that cannot be read is served as `launchUnreadable: <why>`, never as unrecorded; rows
  that cannot be read at all make every architect unreadable with the reason. Not in the plan's
  Decision 1 table (it has no unreadable row); added for "a failed read never looks empty".
- `afx status`: a Profile column after Type, `<profile> · <harness>` on each architect line (after
  its pid/terminal), `↳ launch record unreadable: …` under an unreadable one; `--json` carries the
  three fields on architects and builders. The Tower-down architect lines no longer print `cmd=…`
  (R9: the stored command's arguments); they print the profile.
- VS Code: the profile name is each builder row's and architect header's description (before held
  and queued counts, and before an architect's wait text), and `Profile: <profile> · <harness>` ends
  each tooltip. The Workspace view's Architects list gets the same from the workspace status's
  architect entries (which now carry the fields), so the Architects list needs no overview read.
- Web: a tag after each builder card's id; each architect tab carries its profile when there are
  several; a single architect (no tab strip) gets it in its terminal toolbar. An older Tower's
  agents render exactly as before (`launchLabel` is null without the fields).

Fixture changes (the plan adds the column and JSON fields, so these pinned the old shape):
`air-1893-status-live-state` (header, column slices, last-active index), `spec-1229-afx-status-pr`
(Gate column index 4 → 5), `spec-2104-first-run-cli` (architects JSON gains the three fields),
`status-naming` (the Tower-down line asserted `claude --resume`, the full command, which R9 now
forbids; it now asserts the profile and that `--resume` is absent).

Local-only failure, not this branch: the web suite has 119 failures on this Mac (every test that
renders the real Terminal, plus WorkView.dashboard-host and MachineView): Node 26.15 says
"localStorage is not available because --localstorage-file was not provided" and its global
shadows jsdom's. CI on main passes the same suite. None of those files import what this phase
changed.

Phase 6, verified: the dashboard in a browser (Playwright, 4 cases on a scratch Tower) and the done-when
composite on a scratch Tower (10/10 in `spec-2178-profiles-tower.e2e`): a builder on the default, one on
codex and an architect on agy, one command line each; after a Tower restart each is the same process
with the same command line, and `afx status --json` labels all three. 13 mutations, each caught.

- The screenshots caught what the assertions did not: the id cell does not wrap, so an uncapped tag
  squeezed the Title column to a few letters. The tags are now capped and clip with an ellipsis (full
  name in the title), and a case pins that the title loses no more than the tag.
- One more fixture change: `tower-terminals.test.ts`'s `getDb` mock now answers the architect query.

Older agents (R6), checked after the architect asked how an existing agy architect behaves (its command
only in its row, nothing in config): it keeps running, and keeps getting messages, across a Tower
restart, unrecorded; a crash after that restart brings it back on the workspace default; a workspace
stop and start prunes its row (no conversation id, issue 1150's rule). All three are what main does
today. Reported to the architect with the question whether R6 stands. There is no built-in agy harness
for launching, so an agy profile always needs a `harness.agy` block.

## Phase 7 (page_profile_pick), 2026-12-10

First, the line promised to the architect on R6: `afx status` (Tower up or down) prints, under an unrecorded
architect started on another program than the workspace default, that once it exits it does not come
back on it, with the steps to keep it and that they start a new conversation. One on the default's
program gets no line; config that cannot be read says so. Programs only, never arguments (R9).

VS Code *Spawn Builder* asks for a profile after the protocol, and *Add Architect* after the name, from
`afx profiles --json` run in the window's workspace. No pick when only the default starts there.
`commands/profile-choice.ts` is the vscode-free half, `profile-pick.ts` asks. A `choose: person` profile
is confirmed in a modal naming its harness; only that adds the person's flag.

- The relay could choose a profile after all, on main's code too once `--profile` exists: its
  `spawn-builder` argument went straight into `afx spawn <value>`, so `--profile=x` was read as a flag
  (protocol mode, profile x). Spawn Builder now refuses anything that is not an issue number or key.
  `command-relay.ts` is unchanged; the test drives the relay down to the `afx spawn` arguments.
- A list that cannot be read (config that does not load, `afx` missing or hung) says why and starts
  nothing; it is never taken for "only the default".
- Add Architect's request now goes to `main` as the person (`[USER via VS Code]`, as Approve's does).
  It went with no sender, framed as an architect's instruction, under which "the person confirmed this
  choice" is a claim `main` has no reason to act on.

Fixture change: `spawn-builder-not-found` mocks `execCodevCli` (the list has only the default).
Verified: the extension's unit suite (2171), a real `afx profiles --json` from a scratch workspace read
by the pick's own reader, and 17 mutations, each caught. Not run in a real VS Code window.

## Phase 8 (docs_and_role), 2026-12-10

The docs, in both trees: an `afx profiles` section in `resources/commands/agent-farm.md` (defining,
choosing, refusals, what sticks, the listing, the worked agy example), the same material shorter in
the four copies of the `afx` skill, the architect role's line on the person's flag, and the
`--architect-cmd` examples (agent-farm.md, INSTALL.md, arch.md) replaced, since `workspace start` and
`add-architect` now refuse it. Skill hashes regenerated.

- The agy block is an example with invented values, as the architect ruled, and says so. Its
  `--prompt-interactive` is a flag in agy's own help text; nothing was launched.
- The skill carries the whole agy example rather than pointing at agent-farm.md: adopters do not have
  that file on disk (#1910's rule).
- `spec-2178-docs.test.ts`: every profile example in the shipped docs is resolved by the code a start
  runs, so no doc can show one that is refused. Four mutations, each caught, with a passing control.

## Review phase, 2026-12-10

Merged origin/main (fed7c4d15, 69 commits, no conflicts; main still at migration v27, #2172 still
open, so v28 stands). Reread the spec clause by clause against the code before writing the review,
and found three gaps, fixed in c83ac70b8 with eleven tests (ten mutations, each caught):

- R11's last clause, "a start on the new machine is checked by R4", was in no plan phase. A start
  from a recorded profile or one-off is now checked by R4 e–h again (workspace start, a recreated
  sibling, `--resume`); a relaunch of one already running is not. A sibling not started is named
  in `afx workspace start`'s output, not only Tower's log.
- R4h looked up a relative program path (`./tools/agent`) from Tower's own directory; now from the
  workspace (the worktree for a resume), where the agent runs it.
- A `default` builder on a custom `shell.builderHarness` lost `afx refresh` (record before script)
  and, with `env X=1 codex`, mail delivery. For a default, the script is read first again, as
  before records; a recorded profile still reads its record first.

Review file written; arch.md gains "Agent launch records and profiles" (cold; arch-critical is at
its cap), five lessons to lessons-learned.md (cold).

PR #2216 opened. The PR consultation: codex REQUEST_CHANGES (two points, both held), claude APPROVE.
Fixed in 05953dcf7, with tests and five mutations each caught:

- `afx spawn N --resume --profile` looked up a relative program from the workspace; a resume's
  choice is now resolved once its worktree is known, and looked up there.
- `afx workspace start --profile` adopted and registered a new directory before refusing a bad
  profile; the choice is now checked first.
- Two of claude's nits: step h's words for a one-off, and `afx status`'s Profile column width.

Rerun on 05953dcf7: unit 15,085 passed, e2e 10/10, Playwright 4/4.

Round 2: both lanes APPROVE. Then CI and Windows, which I should have watched from the first push:

- Tower Integration Tests failed on every push, in spec-2104-workspace-move.e2e: a real fault. A
  builder's record is a file in its worktree, so it moved with an exported workspace, and a default
  builder resumed on the old machine's command. Import now disowns a default's record. (My first
  fix left it out of the export, which broke Spec 2104's rule that git status reads the same.)
- The Windows run failed 33 tests in four of our own files: POSIX-only fixtures (no `.exe`, CRLF,
  `USERPROFILE`). Test files only.

The architect's integration review: REQUEST_CHANGES, one finding. A start held for sign-in kept its
choice only in Tower's memory, so a Tower restart lost it, an ordinary start replaced it, and an
edit of the profile changed what started (an old `choose: person` approval included). I had listed
half of this as a follow-up; it was a fault. Now the resolved record is written to the architect's
row as the hold is accepted, the architect agreeing to a held row for a sibling that has none, on
two conditions: every list of architects says it is held (never running or dead), and #1150's
pruning exempts only a row with a record that has never had a terminal or a conversation.

Thirty mutations of that change, each caught. Unit 15,127 passed, e2e (Spec 2104 and 2178) 27/27 with
a new held-start file that holds, restarts Tower, signs in and starts on a scratch Tower, Playwright
5/5, web, VS Code, Work view and sdk suites passed. `afx machine`, the Stream Deck and the dashboard's
tabs still list running architects only.

The owner approved the `pr` gate (main-227); the architect asked for the new head before I run
`porch approve`. #2172 (conversation view) merged first on v28, so this step is v29. The text
conflicts were trivial. Two faults git did not see, found by reading what both sides named or called:

- Both PRs serve `harness` on an architect in `/api/state`, meaning different things. #2172 keeps it;
  mine is `launchHarness` there.
- #2172 and #2215 ask the mailbox which harness an agent runs without its name, so a launch record is
  not read. I had left it out in three places of my own too. `SessionAgent.name` is now required.

Both have tests; eighteen mutations, each caught.

The architect read the new head and gave the go; the owner's approval (main-227) is recorded at the
`pr` gate. CI on it failed once, in `bugfix-2161-body-refusal.e2e` (two test Towers on one port;
issue 2219), and passed on the next head.

Verify, before the merge, on this head: a scratch Tower and stand-in programs, never a real agent.

- One line each started a builder on the default, a builder on `codex`, an architect on `agy` and an
  architect on claude through a wrapper script. An unknown profile, and a `choose: person` one
  without the flag, were refused and created nothing.
- With every profile then gone from config and the default changed to codex: after a Tower restart
  the same four processes ran; after a workspace stop, start and `--resume` each came back on what
  it was started on, the wrapped architect in its own conversation.
- `afx status`, `/api/state` and the dashboard in a browser named each one's profile. The
  conversation view was offered on the wrapped architect and not on the agy one.
- `spec-2178-profiles-tower.e2e` (the done-when composite) and `spec-2178-held-start.e2e`: 12/12.

A Claude architect nobody has spoken to is not brought back by a workspace stop and start, because
it has no conversation (the rule of issue 1150, as on main). It is the same on a profile.

Left for the owner, on his word: the done-when with the real programs, and the VS Code pickers.
