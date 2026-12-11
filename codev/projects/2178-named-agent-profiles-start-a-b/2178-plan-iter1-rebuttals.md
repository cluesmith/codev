# Plan 2178, review round 1: answers

Two reviewers ran: codex (REQUEST_CHANGES) and claude (COMMENT). I checked each claim about the code
against the files before answering. Every one I checked held. Nearly all points are accepted and the
plan changed. The one partial acceptance is the overview benchmark, which became a count rather than
being cut (claude's 7b is folded into an accepted fix).

## Codex (REQUEST_CHANGES)

**1. A recorded `default` with `harness: null` re-reads the current `shell.architectHarness`.**
Accepted; this was a real R5 hole. Phase 3 now resolves the provider with
`resolveHarness(record.harness ?? undefined, customHarnesses, recordedCommandText)`. A null recorded
harness resolves from the recorded command alone (detection, else Claude's, as today), and never from
current config. Only the custom `harness` block is looked up again at each launch, as R5 states.
Decision 1 says so. Phase 3 has an acceptance line and a test: set `shell.architectHarness` after the
start, and the relaunch is unchanged.

**2. Decision 1's nullable harness vs. R5/R7's representation.**
Accepted as a clarification; the representation is unchanged. Decision 1 now carries one table giving
storage, `afx status` and `--json`/overview for each of the four cases: unrecorded, default naming a
harness, default naming none, and profile or one-off. The rule is that `profile` alone tells recorded
from unrecorded. R7's "`null` when unrecorded" holds: an unrecorded agent has both null. A default
naming none has `profile: "default"` and `harness: null`, matching what `afx profiles --json` already
reports for that default (R2: "`harness` null when its command names none"). I kept null rather than
recording `claude`, because recording it would change what mail and sign-in do for today's default
users, and R10 and the Unchanged criterion forbid that. The Phase 6 overview test covers each row of
the table.

**3. R11 check skipped for `--profile default`.**
Accepted. Phase 4 now probes liveness before **any** `--profile` (including `default`) or `--cmd`.
Only a start with none of these flags skips the check. The acceptance line and
`spec-2178-older-tower.test.ts` cover `--profile p`, `--profile default` and `--cmd`.

**4. Phase 8 would ship without the agy example.**
Accepted. R13 makes the example required. The request to the architect moves to the start of Phase 1
(a Phase 1 deliverable), which leaves the whole implementation for the block to arrive. Phase 8 is not
done without it. If it has not arrived, I commit nothing for the example, report myself blocked, and
wait. The risk row is updated.

**5. Phase 5 depends on Phase 3.**
Accepted. Phase 5 now reads "Dependencies: Phases 1 and 3", with the reason. The phases JSON carries
no dependency field, so nothing else changes. The order (3 before 5) already satisfied it.

**6. The overview benchmark and conditional cache go beyond the spec, and a 5 ms threshold is noisy.**
Partly accepted. The timing benchmark and the conditional cache are removed. The plan-phase checklist
asks for a measurement wherever there is a cost, so the cost is now measured as a count: the Phase 6
overview test asserts one record read per builder and one `architect` query per workspace per build.
That is deterministic, with no timing noise, and it fails on a regression rather than drifting. The
cache is a named follow-on only if the overview ever shows the cost.

## Claude (COMMENT)

**1. Changing `buildWorktreeLaunchScript`/`startBuilderSession` signatures breaks existing tests.**
Accepted, and checked: six test files call them positionally, two more than the review counted
(`windows-launch-sites`, `bugfix-2101-resume-without-forge`). Both functions keep their parameters,
and each gains an optional trailing `launch?: BuilderLaunch`. Absent, they behave as today. This is
the same discipline Phase 3 applies to `tower-utils`.

**2. An unreadable architect record must not silently become the default.**
Accepted. Phase 2 now maps a row to three outcomes: `profile` NULL (no record, R6), a well-formed
record, and `profile` set but unreadable. In Phase 3, an unreadable record refuses a start, naming how
to re-choose, and configures no auto-restart on a re-bake; it never falls back. A row read that
*throws* is treated as no record only on a fresh start, as the session-id read beside it already is,
and that is what `tower-instances.test.ts`'s `getDb` mock without `.get` relies on. On the re-bake, a
throwing read configures no auto-restart. Tests are in `spec-2178-architect-record-state` and the
Phase 3 acceptance.

**3. Import's C8 decision reads `harnessOf(cmd)`.**
Accepted; this was missed, and it is in both export (`workspace-export/rows.ts`) and import
(`workspace-import/validate.ts`). The C8 decision now reads the recorded harness first, then
`harnessOf(row.cmd)`. The seam keeps its signature, so the existing import tests run unedited. The
acceptance line says an agy record starts fresh on import.

**4. Export's forward compatibility.**
Accepted, with the review's own remedy narrowed. Export writes the three columns only for a profile or
one-off record. A default or unrecorded architect exports exactly as today, so most archives stay
importable by an older Tower, and on the new machine such an architect starts on that machine's
default with R6's notice. An archive carrying a profile record is refused by an older Tower's existing
`unknown-column` check, naming the column. That is stated as a limit, because R11 does not ask an
older Tower to read what it does not know. Import accepts the columns as optional.

**5. Where `recordedHarness` sits in `resolveAgentProfile`.**
Accepted. The plan now places it after both `resolveProfile(command)` and the
`detectHarnessFromCommand` guard, and before the script and config tiers. The mail-tier test gains the
case: an `opencode` command with a recorded `claude` gives null (held).

**6. Where the `--architect-cmd` refusal reads the flag.**
Accepted. Each action reads `program.opts()`, which covers `afx --architect-cmd x workspace start`.
The after-subcommand form is already rejected by commander as an unknown option, and is left as it is.

**7a. Per-layer validation makes a malformed machine-level profile fail unrelated commands.**
Accepted as a stated consequence. It matches the `harness` block's existing fail-fast contract, and
per-layer validation is what lets the message name the file.

**7b. `heldMailNotice` sources in a CLI with no worktree.**
Accepted and made precise. `default`'s `why` is the notice `codev doctor` prints today for that role.
`configuredMailNotices` is split into one helper per role, which both callers use: an architect's
sources pass `scriptHarness: () => null`, and a builder's pass `harnessInvokedIn` of its command line,
as doctor does.

**What could be cut: the overview benchmark.** Answered under codex 6.

**Also fixed from claude's verification notes:** the `send-architect-identity.test.ts` edit now
includes the new step's sentence in the comment above the pinned version, as well as the number.
