# bugfix-2417 thread

Issue #2417: a new Codex architect does not come up. Two parts, one PR: Codex's start-up update
question, and `/arch-init <name>` left unsent in Codex's box.

## 2026-12-16: investigate

**Part 1, the update question.** Codev never passes anything about Codex's update check, so a
Codex started with no prompt (architect, relaunch, Machine Manager) opens on "Update available …"
and waits for a key whenever a newer release is out. The finding and the screen are R12a of Spec
2410 (read from origin/builder/aspir-2410; its fixture and test stay with that project). The
launch funnels that need the key, all synchronous:

- Architect under Tower: `architectLaunchFor` (servers/architect-launch.ts) is the one resolver
  behind every start, add, recreate and restart re-bake; every later form (clean-exit rerun, crash
  relaunch) is built from its `argv`. For Codex (no `session`) every path ends in
  `buildArchitectArgs`.
- Architect without Tower: `afx architect` (commands/architect.ts).
- Builder: `startBuilderSession` and `buildWorktreeLaunchScript` (spawn-worktree.ts) build every
  loop form on the base command, as the lifecycle reporter already does (`withLifecycleReporter`).
  Every caller passes the builder's launch record.
- Machine Manager: every launch takes its base args from `splitCommand(shell.command)`
  (`resolveMachineManagerLaunch`, `resumeLaunch`, `freshLaunchFor`).
- Profiles and one-offs reach the same funnels with their provider, so "harness is codex" means the
  built-in `CODEX_HARNESS` provider.

Plan: an optional `launchArgs` on the harness provider; Codex's adds
`-c check_for_update_on_startup=false` only when a probe (`<program> -c
check_for_update_on_startup=false features list`, 5 s, once per program per process, run through
`commandLaunch().spawnSync` so Windows `.cmd` shims work) succeeds, and never when the command
already names the key. Applied at each funnel above.

**Part 2, `/arch-init`.** Codex's public docs (developers.openai.com/codex/skills, now served
from learn.chatgpt.com/docs/build-skills): a skill is named in a message with `$name` or picked
with `/skills`; skills are not slash commands; "the model can select a skill when its `name`
matches your task". The docs list `.agents/skills` (repo) and `~/.agents/skills` (user), not the
`.codex/skills` Codev installs: reported to the architect, not fixed here. Lines that prescribe
`/arch-init <name>`: the `afx` skill's "Recreating a dead architect", `arch-save` (the scheduled
re-init and the by-hand recovery), `arch-init`'s own save loop, and `agent-farm.md`, in both trees
and both harness copies (byte-identical). The architect role names no such line; no code sends it
(one sdk comment mentions it). Fix: the known-good plain words, harness-neutral, no `$` (a shell's
double quotes would expand it).

**`afx send`'s answer in that case.** Today: `delivered`. Tower marks the row delivered once the
write, Enter included, completes (mailbox-delivery.ts, "point of no return"); the echo check then
finds `archinitmain` newly on screen (in the composer), so it is even `verified`. The next message
is held `busy:user-text`, because the line now holds that text. Tower could see it (the gate's
classifier reads `user-text` in Codex's composer), but telling it after the Enter means a post-Enter
composer read in the delivery path, a new `unverified` cause through types, sdk, CLI and JSON, and
measuring per app that a queued mid-turn Enter clears the composer (else a false "not submitted").
That is a larger change to the gate: told the architect, not built here.

## 2026-12-16: fix

Architect's word on the investigation: the `delivered` answer is issue #2418 and the skill folder is
#2419, both not mine. #2419's builder found from Codex's source that Codex does read
`.codex/skills` and names a skill `$arch-init`; it owns the Codex copies' other `/name` wording.
Mine is the init line alone, as plain words that carry their own instruction.

Built:
- `utils/codex-update-check.ts`: the probe (5 s, once per program per process, through
  `commandLaunch().spawnSync`). Under a test runner nothing is probed unless the test asks, so no
  real Codex runs in a test (existing suites launch bare `codex` commands).
- `HarnessProvider.launchArgs` plus `harnessLaunchArgs()`, Codex only, applied at
  `architectLaunchFor`'s argv, `afx architect`, the builder script's base command (both
  builders), and the Machine Manager's `launchBaseArgs`.
- The plain-words line in the afx, arch-save and arch-init skills (both trees, both harness
  copies) and agent-farm.md. No `$` or backticks, since a double-quoted shell line would expand
  them. Skill hashes regenerated.

Surprise: in a fresh worktree, 6 related suites failed with "Skeleton directory not found" until
`npm run build` in packages/codev made `packages/codev/skeleton`. They are environmental, not this
change; all 17 related files pass after the build. The regression test fails 8 of 17 with the pre-fix
funnels and skills put back (the 9 passing are the probe and the "absent" cases, which hold either
way).

Release-note line (for the architect's UNRELEASED.md, which is edited off-branch): Codex agents
Codev starts no longer offer Codex's update; a person's own Codex still does.

Architect's review of the fix: keep only a definite probe answer. Done: exit 0 (yes) and a non-zero
exit (no) are kept for the process; a timeout, a signal or a start error is not kept, logs one line,
and the next launch asks again (a test has a slow Codex get the key on its next launch). Awaiting the
probe was weighed and left: `architectLaunchFor` and the session manager's `FreshLaunch.next` are
synchronous, so the first Codex launch after a Tower start can pause Tower up to 5 s per program.
The PR says so.

## 2026-12-16: pr, review round 1

PR #2423. CMAP: codex APPROVE (no issues); claude APPROVE with four points, all taken:
- The deadline test asked for a yes under the 300 ms deadline (a full Node start, two on Windows):
  the second probe now runs at the normal deadline. For that, the test seam no longer clears kept
  answers (each test starts with none anyway), so the yes still proves the timeout was not kept.
- A refusal was kept with nothing logged: now one info line, once per program per process.
- Callers that read only `architectLaunchFor(...).spec` (sibling liveness at workspace start, the
  pre-flight of a chosen main launch) built argv and so paid the probe: argv is now a memoized
  getter, built when a launch reads it.
- A builder shell line starting `NAME=value codex …` probed `NAME=value` (a start error, logged on
  every launch, no key): `harnessLaunchArgs` now takes the first word after the assignments.

Review round 2 (on 99872e746): codex REQUEST_CHANGES. A wrapper that starts Codex
(`shell.architect: "./start-agent.sh codex"` with `architectHarness: codex`, supported since #2083)
was probed as `./start-agent.sh -c … features list`, without the word it needs. Taken: a program
named `codex` is probed alone, as the issue gives it; any other program (a wrapper) is probed with
its words up to its first option (`./start-agent.sh codex -c … features list`). The answer is kept
per probed words. Tests: a stand-in wrapper that starts Codex only on `codex`, as an architect
default and as a builder shell line.

Claude, round 2 (on 99872e746): APPROVE, with points:
- Evidence. Spec 2041's readiness evidence (Codex 0.167.0) did not prove the key: the question
  showed 2 of 2 with it and without, after 3 of 3 not shown that morning. Spec 2410 R12a (0.177.4)
  saw it removed. Cited both in the module header and the PR. No real Codex was run here (the
  architect's rule); Spec 2410's R13 sees it on a real agent. Told the architect.
- Re-asking with no pause after a no-answer (each crash relaunch can pay 5 s): not changed. The
  architect asked for a no-answer not to be kept; a 60 s pause is the architect's call, and I
  offered it.
- The `cmd` column shows the key (the words run); the record keeps the command as written. The PR
  wording is now exact about which is which.
- `afx architect` had no test: two cases added to af-architect.test.ts (key after the command,
  ahead of extra args; none for Claude).
- A program path with a space is probed by its first part: documented, not changed.
Without the fix: 12 of the regression test's 22 fail, and the Codex case in af-architect.

Architect on round 2's points: (1) the PR and gate text must not say the question is gone: the
launches carry the key, it removed the question in the one real check (0.177.4), an earlier one
(0.167.0) did not prove it, and where it does nothing a launch is as today. (2) Take the pause: a
no-answer is still never kept as a refusal, but that command's launches go without the key,
unprobed, for 60 s, then the next asks again (Tower stopped answering for 3 minutes under load
today, exactly when probes time out and a relaunch loop would pay 5 s a pass). Done, with tests on
a fake clock (only Date faked). Worst case: Tower blocks up to 5 s once per Codex command after a
Tower start and, while a probe gets no answer, at most once a minute per command.

Round 3 (on ab2a3b172): codex APPROVE (no issues), claude APPROVE (none blocking). Also taken: the
refusal log line names the probe's exit, not the key (a Codex without `features list` exits
non-zero too); the sign-in gate names the program from the launch record, so a held architect is
not probed. Noted in the PR: the probe runs a user's wrapper for real.

Round 4 (on 4d8d4157d): codex REQUEST_CHANGES, two real points, both taken:
- The probe ran in Tower's folder: a relative wrapper (`./start-agent.sh codex`) resolved there,
  and its kept answer was shared across workspaces. Now every funnel passes the launch's folder
  (workspace, worktree, Machine Manager home); the probe runs there, a relative program is resolved
  there and kept per resolved path. A test has two workspaces' wrappers, one taking the key and one
  refusing it, each answered for itself.
- A shell line's leading `NAME=value` were dropped from the probe (`PATH=… codex` could probe
  another Codex). Now such a line gets no key and no probe: it cannot be probed faithfully without
  running it through a shell.
Claude round 4: APPROVE, nothing blocking. Taken: a timed-out probe is killed with SIGKILL, since a
child that ignores SIGTERM would hold Tower's thread past the deadline (the stand-in now ignores
SIGTERM; without SIGKILL the probe blocked 10.1 s and the test fails). The header says a wrapper is
run for real. Not taken: bounding a kept refusal (the architect's rule keeps a non-zero exit as no).

Round 5 (on 3e1332487): codex APPROVE (no issues), claude APPROVE. Claude found the PR's "the
sign-in gate avoids probing" inaccurate: `recordHeldChoice` still read `launch.argv` for the held
row's `cmd`, so a held (signed-out) architect was probed, and a refusal from a signed-out Codex
would have been kept. Fixed: the held row records the chosen command; only the launch after sign-in
probes. Header notes a timed-out Windows `.cmd` wrapper's child may outlive it. A one-line change,
so no sixth review round.

## Merge of main after #2419 (PR 2425)

#2419 renamed the skills in the Codex copies to `$name`; it conflicted with this branch in the
Codex arch-init skill (both trees) and the shipped skill hashes. Took main once, as a merge. The
skill text keeps both: `$arch-save` from #2419, and "schedules the re-init line" / "human sends
the re-init line" from here. arch-save merged by itself. Hashes regenerated after the merge was
committed (the generator refuses mid-merge), folded into the merge commit. No code moved: the
merge brings only test files and the hashes into `packages/`. Ran the skill, hash and docs test
files one at a time.

## The integration check on 2845b0c4c: the scratch-Tower e2e really probes

"Tower Integration Tests" failed 4, all in `spec-2178-profiles-tower.e2e.test.ts`, all from this
change. `afx spawn --profile codex` runs from the CLI, whose env the test writes out (no `VITEST`),
so it really probes the stand-in codex, in the builder's worktree. The stand-in logs every run, and
the test took the probe's run as the builder's:
- launch 1's argv was the probe's (`-c check_for_update_on_startup=false features list`);
- the restart test's "builder" pid was the probe's, which had exited: no fault in what is recorded
  or reconnected. With the probe told apart, the builder's pid is alive across the restart, it is
  not started again, and it is not probed again;
- launch 2 (after `--resume`) carries the key, after the profile's words and before the role flag,
  where the test expected the role flag;
- the done-when test ran `ps` on the probe's pid, gone.
The stand-in answered yes only because its stdin was /dev/null and it exited on EOF; it now
answers `features list` and exits 0, as Codex does. The test now states the probe (once per
`afx spawn` process, before the launch, not counted as a run, none on a Claude builder) and the
key's place. Test files only; nothing in src outside `__tests__` changed.

e2e files that start a codex through a Codev launch path: this one and `spec-2136-stream` (a
wrapper architect on the codex harness). The others naming codex only stub its sign-in check,
rename a setting, or open codex-named terminals through the terminal API, which no probe reaches.
Found while checking: the test Tower inherits the runner's `VITEST`, so Tower's own launches are
never probed in an e2e; `spec-2136-stream` passes but does not exercise the probe.

## The reported case on a scratch Tower: a Codex architect Tower starts

The architect asked to close the gap. New `bugfix-2417-codex-architect-tower.e2e.test.ts`: a
scratch Tower with `VITEST` and `CODEV_TEST_ISOLATION` cleared (still its own port, state,
sockets, HOME, `NODE_ENV=test`, no Machine Manager, the guarded PATH), `main` on the stub, and
`studio` added on a codex profile whose program is the stand-in. Checked what clearing `VITEST`
turns on in Tower: the probe, and porch's real IO and auto-open switches, which Tower does not reach
here; the usage readers also key on `NODE_ENV=test` and stay off.
- Tower probes once, in the workspace, before the launch; the probe's record has an empty architect
  name (Tower's own env), not `studio`. The launch is exactly the profile's words, the key, the
  role flag. The architect row keeps the command without the key.
- After a Tower restart: reconnected, not started again, and probed once more. That is the design:
  answers are kept per process, and the startup reconnect builds the crash relaunch's words
  (`buildArchitectReconnectRestartOptions` reads `launch.argv`) so a later crash carries the key.
- A crash after the restart relaunches with the key in the same place and no further probe.
3 of 3 pass, the file run alone. First run failed one assertion of mine (expected the probe's
architect name null; it is ""): no fault in src. Test files only.

## Merge of main after #2402 (PR 2422)

#2402 edits the afx skill in all four copies, as this branch does. Git merged them cleanly, but the
merged afx skill's hash was in neither branch's list, so main was taken once more as a merge and the
hashes regenerated after it (one new afx hash, for the Claude and Codex copies alike), folded into
the merge commit. The merge brings #2402's peer code, none of it in a file this branch changes but a
comment in `tower-client.ts`, which merged by itself. Build ok; 34 skill, hash and docs test files
and the two scratch-Tower e2e files (spec-2178-profiles-tower 10, bugfix-2417-codex-architect-tower
3), each run alone, all pass: 967 tests.

## Approved and merged

adf0a2195 went first-run green on all 11 checks, and `codev check pr` reported CLEAR. The owner
approved the `pr` gate on 2026-12-17 through the Attention page (main-371), relayed by the
architect. Recorded with `porch approve`; porch wrote its final record and pushed it. This entry
goes on top of that record, and the PR is merged at the head porch's merge task names, as a merge
commit, with the branch kept.

What a later reader may want from this project:
- Every Codex launch Codev makes (architects in and out of Tower, builders and their relaunch
  loop, the Machine Manager) carries `-c check_for_update_on_startup=false` where a probe shows the
  Codex takes it. The key removed the update question in the one real check (0.177.4); an earlier
  check (0.167.0) did not prove it, and where it does nothing a launch is as before.
- The probe is synchronous inside Tower: up to 5 s once per Codex command per Tower process, and at
  most once a minute per command while it gets no answer. A reconnect after a Tower restart probes
  once, since it builds the crash relaunch's words.
- A test Tower inherits the runner's `VITEST`, under which nothing is probed; the e2e for a Codex
  architect clears it.
- The init line is plain words in every skill copy; Codex leaves `/arch-init` unsent.
