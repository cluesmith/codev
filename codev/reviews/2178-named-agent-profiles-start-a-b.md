# Review: Named agent profiles: start a builder or an architect on a chosen command in one flag

## Summary

A person writes named profiles (a command and its harness) into config once. They then start a
builder or an architect on one with `--profile <name>`, or on a one-off with `--cmd` and
`--harness`. Every agent records what it was started on, and every relaunch runs that record,
never current config. `afx status`, VS Code and the dashboard show each agent's profile. The work
shipped in eight plan phases and three sets of fixes at review: from rereading the spec, from the PR
consultation, and from CI and the Windows run. The owner's done-when ran on stand-in programs on a scratch Tower; the owner
runs it with the real programs at verify.

## Spec Compliance

- [x] **R1** (Phase 1): profiles from the machine, workspace and local layers. A same-named entry
  in a higher layer replaces the lower one whole, and `null` removes it. Each malformed shape fails
  load naming the profile and the file, `$` and a backtick included (`spec-2178-profiles-config`).
  The same profile reaches a builder's process and an architect's as the same argv
  (`spec-2178-command-words`, Phase 5).
- [x] **R2** (Phases 1, 4, 5): `--profile` on `afx spawn` in all four worktree modes, on
  `add-architect` and on `workspace start`. `--cmd`/`--harness` work on the same commands. The
  exclusive, unpaired and `--shell` combinations refuse, and so does `--architect-cmd` on the
  architect commands. `afx profiles --json` returns the stated shape (`spec-2178-spawn-flags`,
  `-architect-flags`, `-afx-profiles`).
- [x] **R3** (Phases 1, 4, 5): a `choose: person` profile and a one-off refuse without
  `--a-human-explicitly-approved-this` and start with it. The role line is in both trees' architect
  role (Phase 8).
- [x] **R4** (Phases 1, 4, 5; review fix): each of a–h refuses with its own message. Afterwards no
  worktree, porch project, row, terminal or hold exists, at Tower and at spawn. At review, a start
  from a recorded profile is checked again by e–h, and a relative program path is checked from the
  workspace, where the agent runs it (see Deviations).
- [x] **R5** (Phases 3–5): an agent on profile X keeps X's command and harness after a config change
  through every path the spec lists: crash relaunch, clean-exit rerun, Tower restart (both re-bake
  sites), workspace stop+start for `main` and for a sibling, builder `--resume`, and
  `workspace recover`. `--resume --profile Y` switches a builder and records Y; a change of harness
  starts a fresh conversation and says so (`spec-2178-architect-relaunch`, `-builder-resume`, the
  Tower e2e).
- [x] **R5 sign-in** (Phase 3): with `main` on claude and a sibling on codex, codex signed out holds
  only the sibling, under its own key (`spec-2178-sign-in-per-agent`). A held start keeps what was
  chosen for it through a Tower restart and an edit of the profile (integration review fix;
  `spec-2178-architect-choice`, `spec-2178-held-start.e2e`).
- [x] **R4/R5 custom harness** (Phases 3, 4): the stand-in `agy` on custom harness `agy` passes R4.
  It starts with the block's `roleArgs`, receives `afx send`, and after the config is restored comes
  back as agy from every relaunch path, including workspace stop+start, where the sibling is kept,
  not pruned. Command `agy` with harness `claude` is refused by g. A removed block refuses a start
  and stops a relaunch (Tower e2e, 10/10).
- [x] **R6** (Phases 3, 5): an older row or worktree starts on the default with its notice, then has a
  record. An unparseable `.builder-launch.json` refuses, naming the file and `--profile`.
- [x] **R7** (Phase 6): `afx status` (table and `--json`), VS Code's Builders and Architects views,
  and the web dashboard (Playwright, 5/5) show each agent's profile. Its tooltip, or `--json`,
  carries both values.
- [x] **R8** (Phase 7): VS Code *Spawn Builder* and *Add Architect* offer the pick. A
  `choose: person` profile is confirmed in a modal. The relay cannot pick (Spawn Builder now refuses
  any argument that is not an issue id).
- [x] **R9** (Phases 1, 6): profiles have no `env`; output and logs print the profile, the harness
  and at most the program, never arguments. The docs say never to put a secret in a command.
- [x] **R10**: profiles and one-offs always name their harness. The default path keeps today's
  resolution, so #1062 stays open for it.
- [x] **R11** (Phases 2, 4; review fix): a profile request to a Tower older than the migration
  refuses, and nothing starts (`spec-2178-older-tower`). Import carries a profile record
  (`spec-2178-import-record`). The spec's "a start on the new machine is checked by R4" was missing
  until the review fix.
- [x] **R12 / Unchanged**: the Machine Manager, `afx architect`, a first start on the default path,
  and the `TOWER_ARCHITECT_CMD` stubs are unchanged. `tower-utils`, `tower-instances`, the Machine
  Manager suites and the `afx architect` tests pass unedited. Existing fixtures that were edited
  are listed under Deviations.
- [x] **R13** (Phase 8): the `afx` skill (four identical copies) and `agent-farm.md` in both trees
  cover the block, the flags, `afx profiles`, R9's rule, R3's line, and the worked agy example.
  `spec-2178-docs` resolves every profile example in the shipped docs with the code a start runs.
- [ ] **Done when** (with the owner's run): the composite passed on stand-ins on a scratch Tower
  (Phase 6): a builder on the default, a builder on `codex`, an architect on `agy`, one line each.
  After a Tower restart each was the same process with the same command line, and `afx status
  --json` labelled all three. The owner's run with the real programs is at verify (he has agy; this
  machine's tests never launch codex or agy).

## Deviations from Plan

- **Phase 1:** OpenCode is marked builder-only through a new `serves` field on `HarnessProvider`
  (R4e), and `configuredMailNotices` is split per role so that `afx profiles` and `codev doctor` say
  the same thing. The plan asked for the owner's agy block at this phase; Phase 8 superseded that.
- **Phase 2:** the migration was built as **v28**, not v29, and is v29 since the merge with main
  (*Merge with the conversation view* below). Main was still at v27, and a gap would stamp 28 on
  fresh installs and later skip that step. The architect agreed: whichever of this PR and #2172
  (the conversation view, also v28) merges second renumbers. The new tests read
  `AGENT_LAUNCH_SCHEMA_VERSION`, so a renumber touches `migrations.ts`, the schema comments and the
  version-pin tests only. Five version-pin tests were bumped, not one (accepted by the architect).
  Export refuses a workspace with an unreadable architect record, and import refuses a carried
  `default` record. Adjacent fix: the import CLI's sign-in list now names a carried record's
  harness.
- **Phase 3:** the resolver returns `{ spec, argv, store, notice }`. `CrashRelaunch.next` gained a
  `{ stop, reason }` answer, so a removed harness block stops a crash relaunch. A row read that
  throws at a start launches the default *without* writing a record. An unloadable config at a
  re-bake configures no auto-restart. Fixture change: `tower-terminals.test.ts`'s db mock gained
  `getDb`. Its four tests had passed only because the row read threw and the old code fell back to
  a plain restart; assertions unchanged.
- **Phase 4:** the routes keep their old call shape when no choice is sent, so the existing
  `tower-routes` assertions stand. A choice replaces an unreadable record. The new e2e asserts
  that nothing is relaunched after a stop of a Tower-restart-reconnected architect; main fixed the
  cause in #2176 (`killSession` resolving by either key), and this test is one main lacks.
- **Phase 5:** the global `--builder-cmd` is a choice, recorded as `default` with that command. An
  unknown `shell.builderHarness` now fails *before* the worktree exists (it used to fail after).
  `--shell` with any choosing flag is refused. A resume onto another harness starts fresh. A
  builder's default harness is detected after env expansion (as `afx spawn` always did). The
  default's script command is `expandEnvVars(recorded text)`: for a `--builder-cmd` holding `$` in
  single quotes, Node now expands what bash would not have. `afx refresh` aborts on an unreadable
  record. Fixture changes: `bugfix-2101-resume-without-forge` and `spec-2104-resume-warning` moved
  their conversation fake from `getBuilderHarness` to `resolveHarness`; assertions unchanged.
- **Phase 6:** `launchUnreadable` is on the wire (not in the plan's Decision 1 table), so a failed
  read never shows as unrecorded. The fields are also on the architect `TerminalEntry`. VS Code shows
  the profile in the row description rather than its label. The web dashboard puts a single
  architect's profile in its terminal toolbar. Tags are capped (10/12 characters, ellipsis): the
  screenshot showed an uncapped tag squeezing the title column. With Tower down, `afx status` no
  longer prints `cmd=`, under R9. Fixture changes: `air-1893-status-live-state`,
  `spec-1229-afx-status-pr` (Gate column index 4 → 5), `spec-2104-first-run-cli`, `status-naming`
  (it asserted the full command, which R9 now forbids), `tower-terminals.test.ts`.
- **Phase 7:** `afx status` notes an unrecorded architect started on another program than the
  default (promised to the architect on R6). `rechooseWords` moved to `launch-profiles.ts` as
  `rechooseSteps`, and the pick is split in two (`profile-choice.ts` is vscode-free). Adjacent
  fix: a relayed `--profile=x` reached `afx spawn` as a flag, so Spawn Builder now refuses anything
  that is not an issue id. *Add Architect*'s message carries `from: VSCODE_USER_SENDER`. An
  unreadable profile list stops the command. There is no VS Code CHANGELOG entry, because it has no
  unreleased section. Fixture changes: `spawn-builder-not-found`, `spec-2104-first-run-cli`.
- **Phase 8:** the agy example's values are invented and say so (architect's ruling). The skill
  carries the whole example, because adopters have no `agent-farm.md` on disk (#1910). New
  `spec-2178-docs.test.ts`. A dangling "override via CLI flags" example was removed. The generic
  `--architect-cmd` mentions (templates, `overview.md`) stay, since they remain true for
  `afx architect`.
- **Review fix (c83ac70b8):** found by rereading the spec against the code before the PR.
  1. *R11's last clause.* A recorded profile or one-off is checked by R4 e–h again at each **start**
     (workspace start, a recreated sibling, `afx spawn --resume`); a relaunch of one already running
     is not. So a program missing on a new machine, or since uninstalled, refuses loudly instead of
     crash-looping a terminal. A sibling that is not started is now named in `afx workspace start`'s
     output, not only in Tower's log. A `default` is never refused for its program, as before.
  2. *R4h on a relative path.* `./tools/agent` was looked up from Tower's own directory; it is now
     looked up from the workspace (the worktree for a resume), where the agent runs it.
  3. *Default builders on a custom harness.* For a `default` builder, the mail tier and `afx refresh`
     read the launch script first, as they did before records, then the recorded harness. Before the
     fix, a `default` with a custom `shell.builderHarness` and a script running `claude` would have
     lost refresh, and `env X=1 codex` would have lost mail delivery. A recorded profile still reads
     its record first. Eleven tests added, ten mutations each caught.
- **PR consultation fix:** the points marked Addressed under *Review Phase* below that changed code.
  A resume that names a profile is now checked after its worktree is found, instead of before
  dispatch; nothing is created or changed before either point.
- **CI fix:** a builder's launch record is a file in its worktree, so it moves with an exported
  workspace, and on the new machine a builder on the default resumed on the *old* machine's
  `shell.builder` command. `afx workspace import` now marks a default's record as disowned, so the
  builder is unrecorded there and starts on that machine's default, as an imported default architect
  does. The file itself still travels, because Spec 2104 has git status read the same on the copy. A
  profile's or one-off's record is kept, and checked there (R11). `spec-2104-workspace-move.e2e`
  caught it in CI. The notice for an agent with no record now reads "before profiles, or on another
  machine".
- **Integration review fix:** a start held for sign-in kept its choice only in Tower's memory, inside
  the held start itself (the plan said so). A Tower restart lost it, an ordinary start replaced it,
  and an edit of the profile meanwhile changed what started, a `choose: person` approval included.
  The resolved record is now written to the architect's row as the hold is accepted, and every later
  start reads the row and checks it again by R4; if the row cannot be written, the start is refused
  and nothing is held. What follows from a row with a record and no terminal:
  1. *#1150's pruning of dead siblings* leaves alone a row with a record that has never had a
     terminal or a conversation on it. An imported row is never one.
  2. *Every list of architects says what it is* (`held until codex is signed in, on profile codex`,
     or `not started yet, … run afx workspace start` after a Tower restart): `afx status` (and
     `--json`, and with Tower down), `afx workspace list`, the Work view, VS Code's Agents tree and
     the machine page. Messages to it wait. The Stream Deck, the dashboard's tabs and `afx machine`
     list running architects only, and still leave it out.
  3. *`remove-architect`* removes it with the workspace stopped too.
  4. *`main` moved to another harness* gives up its stored conversation when the hold is accepted,
     as an unheld start does when it starts, and says so then, with where the earlier one still is.
- **Merge with the conversation view (#2172), after the PR gate's approval:** #2172 merged first, so
  this migration is v29. Two things git merged without a conflict were wrong, and a third was wrong
  here before the merge:
  1. *Two meanings of `harness`* on an architect in `/api/state`: the recorded one (R7, here) and the
     one Tower sees running (#2172), which was written last. The profile label would have read
     `(none named)` for a custom harness. `harness` there keeps #2172's meaning, and the recorded one
     is served there as `launchHarness`. The overview and `afx status --json` are unchanged.
  2. *An agent described without its name* to the mailbox's harness lookup, by the conversation view
     (#2172) and by the no-input-box check (#2215, also new on main). With no name an architect's
     record is not read, so one started through a wrapper script was judged by config.
  3. *The same omission, mine:* three readers on this branch (the dialog check before an interrupt,
     ESC or scheduled interrupt; the dialog an agent is listed as waiting at; and who else shows it)
     left the name out. An ESC or ^C could have gone into a sign-in dialog of such an architect. The
     name is now required by the type, so the compiler finds a caller that leaves it out.

## Consultation Feedback

Two lanes ran (this workspace's `porch.consultation` is codex and claude; there is no Gemini lane).
Per-phase reviews were off, so there were no implement-phase consultations.

### Specify Phase (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: `--shell` builders have nowhere to record. → **Addressed**: `--profile`/`--cmd` with `--shell` are refused.
- **Concern**: array commands not representable. → **Addressed**: argv in both roles; new `command` column holds JSON.
- **Concern**: the synthetic `default` in `afx profiles` underspecified. → **Addressed**: the `--json` shape and `default`'s fields are stated.
- **Concern**: R9's no-secrets guarantee was not true. → **Addressed**: R9 says only what is true and makes "no secrets in a command" a documented rule.
- **Concern**: the done-when changed the issue's target. → **Addressed**: raised as Critical for the person; the architect then established agy through a custom harness as the third harness.
- **Concern**: R4g and wrapper scripts. → **Addressed**: g applies only when both names identify a harness.
- **Concern**: cut the one-off `--cmd`. → **Rebutted**: the issue asks for it; tightened instead (paired flags, R1 rules, `--architect-cmd` refused).

#### Claude (REQUEST_CHANGES)
- **Concern**: the sign-in gate is per workspace. → **Addressed**: per-agent check; `main` and siblings held together only on `main`'s harness.
- **Concern**: `command` means a shell line for builders and argv for architects. → **Addressed**: a profile is argv in both; the builder script quotes each word.
- **Concern**: the `$` ban. → **Addressed**: kept, with the reason stated (a `shell.*` command moved into a profile would run with `$VAR` literally).
- **Concern**: R4f refuses an OpenCode builder profile. → **Rebutted**: the issue asks that an undeliverable harness refuse; the default path still only warns.
- **Concern**: R2 vs R5 on `workspace start --profile`. → **Addressed**: it replaces a record that survived a stop, and is refused while `main` runs.
- **Concern**: default stickiness vs `TOWER_ARCHITECT_CMD`. → **Addressed**: the stub stands in for a default's command and is never recorded.
- **Concern**: cut the VS Code pickers. → **Rebutted**: the issue names the sidebar; tightened (the relay cannot choose; a modal for `choose: person`).

### Plan Phase (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: a recorded `default` with null harness would re-read `shell.architectHarness`. → **Addressed**: it resolves from the recorded command alone.
- **Concern**: Decision 1's representation vs R5/R7. → **Addressed**: one table of the four cases.
- **Concern**: R11 skipped for `--profile default`. → **Addressed**: probed for any `--profile` or `--cmd`.
- **Concern**: Phase 8 could ship without the agy example. → **Addressed** then superseded: the architect ruled for invented values, marked as such.
- **Concern**: Phase 5 depends on Phase 3. → **Addressed**.
- **Concern**: the overview benchmark and cache go beyond the spec. → **Addressed** in part: no cache or timing; the cost is asserted as a read count.

#### Claude (COMMENT)
- **Concern**: signature changes would break six test files. → **Addressed**: optional trailing parameters.
- **Concern**: an unreadable record must not become the default. → **Addressed**: three outcomes, kept apart everywhere.
- **Concern**: import's C8 decision read `harnessOf(cmd)`. → **Addressed**: recorded harness first, on export and import.
- **Concern**: export's forward compatibility. → **Addressed**: columns written only for profile and one-off records.
- **Concern**: where the record tier sits in `resolveAgentProfile`. → **Addressed**: after the running command and its #1475 guard.
- **Concern**: where the `--architect-cmd` refusal reads the flag. → **Addressed**: `program.opts()`.
- **Concern**: per-layer validation fails unrelated commands. → **N/A**: the `harness` block's existing fail-fast contract, stated.

### Review Phase (PR, Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: `afx spawn N --resume --profile` looks up a relative program from the workspace, not the resumed worktree where it runs. → **Addressed**: a resume's launch is resolved once its worktree is known, and looked up there.
- **Concern**: `afx workspace start --profile` on a new directory adopts and registers it before checking the profile. → **Addressed**: the choice is checked first; a refusal leaves no adoption files and no row.

#### Claude (APPROVE)
- **Concern**: a fresh spawn looks up a relative program from the workspace, but the builder runs in its worktree. → **N/A**: the worktree does not exist yet, as the reviewer says; `resolveBuilderLaunch`'s comment now states it.
- **Concern**: step h tells a one-off to fix "the profile's command". → **Addressed**: it names `--cmd`.
- **Concern**: the status Profile column is 18 wide and a profile name may be 32 characters. → **Addressed**: the column is as wide as its longest profile.
- **Concern**: the person's flag with no profile or `--cmd` is ignored without a word. → **N/A**: harmless, as the reviewer says; it changes nothing that starts.
- **Concern**: `expandEnvVars` on a `--builder-cmd`; migration v28 against #2172; `unrecorded` shown for every older agent. → **N/A**: the documented deviation, the agreed renumber rule, and R6/R7 as written.
- **Concern**: the test evidence names an older commit, and CI does not run the new e2e and Playwright suites. → **Addressed**: the suites were rerun by hand on the fix commit, which the PR names. The e2e half does not hold: CI's Tower Integration Tests job runs the whole e2e suite.

### Review Phase (PR, Round 2)

#### Codex (APPROVE)
- No concerns raised.

#### Claude (APPROVE)
- **Concern**: `--builder-cmd` is now expanded by Node at spawn, and its help does not say so. → **N/A**: the documented deviation, seen only with `$` inside single quotes.
- **Concern**: the VS Code tag is capped at 10ch and the web one at 12ch, so `unrecorded` may clip. → **N/A**: cosmetic; the tooltip carries the full value.
- **Concern**: the status column's minimum of 18 has no test. → **N/A**: layout only.
- **Concern**: a relative-path profile can pass at spawn and refuse at resume. → **N/A**: it fails closed, and the docs say to write full paths.

### After round 2 (CI and Windows)

- **Tower Integration Tests** had failed on every push since the PR opened, in
  `spec-2104-workspace-move.e2e`. It was a real fault, which neither reviewer saw: the *CI fix* under
  Deviations.
- **The Windows run** failed 33 tests in four of this project's own files, and no others. The
  fixtures were POSIX-only: stand-in programs with no `.exe`, which R4h rightly called not
  installed; a docs test that matched only LF line endings; and an isolated home set in `HOME` but
  not `USERPROFILE`. Only test files changed.

### Architect's integration review (REQUEST_CHANGES)

- **Concern**: a start held for sign-in keeps its choice only in memory. → **Addressed**: the
  *Integration review fix* under Deviations. I had listed half of it as a follow-up; it was a fault
  in R2 and R5 on that path, and a follow-up was the wrong place for it. Accepted in words.

## Lessons Learned

### What Went Well

- Reading every start path in the code before the spec found that `--architect-cmd` never reached
  Tower and that the architect row's `cmd` was written but never read. The design is built on
  those two findings.
- One resolver per role replaced four duplicated command blocks in Tower. Each relaunch path then
  became a one-line change plus a test.
- Stand-ins named `agy`, `codex` and `claude`, run by absolute path behind a guarded `PATH`, let the
  done-when run end to end on a scratch Tower without launching a real agent.
- Mutation checks at every phase, about 130 in all, each caught.

### Challenges Encountered

- **Merging with an open PR.** #2172 also took v28. The step is gated on column presence and the
  tests read one constant, so the renumber was mechanical. What was not: both PRs had given one field
  name two meanings, and git saw no conflict. A dry-run merge, read for shared names and shared
  functions, found it before either of us had a failing test.
- **A bug wrongly called "still on main"** (Phase 4). I had read main's caller, not the session
  lookup one level down that #2176 had fixed. The patch was dropped and the test kept.
- **The dashboard layout.** Assertions on text and tooltips passed while an uncapped tag squeezed
  the title column; only the screenshot showed it.
- **Faults found only at the PR.** I reran my own e2e file after each change, not the whole suite,
  so a fault in an existing one (the workspace move) waited for CI. The on-demand Windows suites
  ran only at the PR too, and 33 new tests failed there on POSIX-only fixtures.
- **Requirements in no phase.** R11's "a start on the new machine is checked by R4" was mapped to no
  plan phase and passed eight phases unbuilt. A sentence-by-sentence reread at review found it.

### What Would Be Done Differently

- Map the spec's requirements to plan phases clause by clause, not by requirement number, so a
  clause like R11's last one has an owner.
- Render the dashboard in Phase 6's first hour rather than at its end.
- Grep the existing e2e suites for the commands a phase changes (`afx spawn --resume` here) and run
  those, and dispatch the Windows workflow at the first phase that adds path or process code.

### Methodology Improvements

- The review prompt could ask for a clause-by-clause reread of the spec before the PR. Per-phase
  acceptance criteria are written from the plan, so they cannot catch a requirement the plan
  dropped.
- Porch's checks run no e2e or Playwright suite, so a builder runs them by hand. A per-project list
  of "suites this spec added" that the review phase reruns would make that visible.

## Architecture Updates

- Routed: cold — `arch.md`, new "Agent launch records and profiles (Spec 2178)" under Agent Farm
  Internals, beside the #929 harness section. An agent runs its record, never current config; where
  each record lives; the two resolvers; what is read again (a custom harness's block);
  `TOWER_ARCHITECT_CMD`; the R11 probe; and that the profile, never the command, is shown.
- Routed: cold — `arch.md` #929 section: agy is no longer "deferred as an architect"; it runs
  through a custom harness and a profile. Auto-detection is now said to apply to an agent's
  *default* command.
- Routed: cold — `arch.md` sign-in gate: an architect or builder is gated on its launch record's
  harness. Configuration Loading: a started agent's command and harness come from its record.
- Not hot: `arch-critical.md` is at its 10-fact cap. "An agent runs its launch record" matters only
  to someone changing spawn or Tower launch, which the hot map already routes to Agent Farm
  Internals, and it is not stronger than any of the ten.

## Lessons Learned Updates

- Routed: cold — Architecture — a setting that chooses how a process starts is copied at the start,
  not looked up again; a live lookup that fails stops, never falls back.
- Routed: cold — Architecture — "not recorded" and "recorded but unreadable" are different answers,
  and only the first may take the default.
- Routed: cold — Process — reread the approved spec clause by clause before the PR; per-phase
  criteria drop requirements that sit in no phase.
- Routed: cold — UI/UX — a cell that does not wrap gives its width to what is put in it; assert what
  the neighbours lose.
- Routed: cold — Debugging — before calling a bug "still on main", read main's version of every
  function on the path.
- Not hot: each is a sharper case of an existing hot lesson ("verify reviewer/plan claims against
  the actual file"; "'tests pass' is not 'it works'"), and `lessons-critical.md` is at its cap.

## Flaky Tests

- `packages/codev/src/__tests__/spec-1647-posix-script-exec.test.ts`, "a timeout signals the script
  itself": failed once in a full suite during Phase 5 and passed 3/3 alone. On macOS, the first
  run of a freshly written script takes 1–2 s against the test's 1500 ms limit. This is issue 2207,
  and its fix (#2211) is merged on main and now on this branch.
- `shellper-survive-parent-exit.test.ts` leaked one `spawn-helper` once during this project (noted
  on issue 2076). It has not leaked since.
- `packages/codev/src/agent-farm/__tests__/bugfix-2161-body-refusal.e2e.test.ts` failed in setup in
  CI once on this branch (`a5e0fde01`, `ECONNREFUSED 127.0.0.1:14100`), and minutes earlier on
  another branch (a 401). `startTower()` with no port takes the first free one from 14100, and the
  files that do so run at once, so two can pick the same port and one talk to the other's Tower.
  This project's e2e files take ports the OS gives. Left running.
- Not flaky but local: the full `apps/web` suite has 119 failures on this Mac only. Node 26.15's
  global `localStorage` shadows jsdom's ("--localstorage-file was not provided"). With
  `NODE_OPTIONS=--no-experimental-webstorage` it passes, as it does in CI.

## Follow-up Items

- **The owner's done-when with the real programs**, at verify: a builder on the default, a builder
  on codex, an architect on agy, a Tower restart, and `afx status`.
- **VS Code picks in a real window**: the extension's unit suite and a real `afx profiles --json`
  read by the pick's own reader pass, but no real VS Code window was run.
- Per-protocol or per-phase default profiles ("experiments run on X"), left out by the spec.
- Conversation resume for custom harnesses (agy), if agy gains a way to set a conversation id at
  start.
- A Machine Manager profile (R12 keeps `shell.machineManager`).
- #1062 stays open for the default path.
- Pre-existing, not this project's: `afx spawn --task/--protocol/--worktree --resume` cannot find its
  worktree (the id is random per run).
