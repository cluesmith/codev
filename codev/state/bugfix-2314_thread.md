# bugfix-2314 thread

## Investigate

**Cause found.** `SessionLineage.follow` skipped a derived record when its *file* was older than its
parent's (`record.mtimeMs < parent.mtimeMs`). Stopping an architect's terminal makes Claude Code write
its exit lines (`last-prompt`, `api-request-route`, `cost-state`: no timestamp, no conversation) to the
record it was started on, the stored one. The derived record was idle by then, so the stored file became
the newer one at the stop itself, seconds before the restart read the chain. The chain had no child, and
"no child" is logged as nothing: the launch looked like an ordinary resume.

Shown on the real case (read only): the last line of the stored record before the restart is a
`cost-state` whose start time plus duration is the second the terminal was stopped, 38 s after the
derived record's last write. Any stop of the stored process does this, a reboot included, so every idle
moved conversation was exposed, not only this one.

**Ruled out.**
- Sibling exclusion: no other row names the derived session.
- The row without a launch record: `resolveArchitectChain` runs on that path the same.
- A remembered head from before the child existed: heads are kept per record and size; a new record is read.

**What decides instead.** When something was last *said* in each record (the last user or assistant entry
that a person or the model wrote), not when the file was last written. On 412 real derived pairs both
rules agree (read only, times alone); the failing state is the one where they differ.

A resume writes one entry of its own, an assistant entry from model `<synthetic>` ("No response
requested."). It must not count, or one wrong resume hides the chain for good.

**Adjacent, fixed here.** A `claude -p` run from an agent's shell also writes a `derived-from` line, with
`via: subprocess`. It is not where the conversation went. The exit lines happened to hide this at a
restart too; with the new rule it would be followed, so the chain leaves such records out.

## Fix

- The chain compares the last thing said in each record (read from the record's end), not file times.
  File times still narrow which records are read.
- A start, respawn or crash relaunch that resumes a record although something was said later in one
  derived from it says so in a WARNING (log, and the launch notice). It is asked of the records alone,
  apart from what the chain decided, so a reason nobody thought of is not silent either. This bug would
  have shown itself with it.
- Regression test from the real shape: 8 cases, all failing on main's code. On a scratch Tower, with
  the stop itself writing the exit lines: main's build resumes the stale record in silence, for
  `add-architect` and for a workspace start after everything was stopped (a reboot); the fixed build
  comes back in the derived conversation in both.

**An architect already resumed into the stale record.** Not spoken to there: its next restart brings the
other record back by itself. Spoken to there: the stored record truly is the later one, so it stays, in
this fix as before it. To bring the other back: say a line in it (`claude attach <id>` opens the
daemon's session), then stop and add the architect again; the derived record is then the later one and
is followed, as a copy. What was said in the stale record since stays on disk in that record, not in the
conversation. A file touched by the stop no longer undoes this, which before the fix it did.

## PR

PR #2318. Reviews: codex APPROVE, claude APPROVE, nothing blocking. From claude's comments:
- Taken: the warning names the sibling architect that has the later record, so a fork a sibling goes on in
  on purpose does not read as a fault at every workspace start.
- Taken: a test for a compacted record whose only entry is its summary. In real records every such summary
  is a plain user entry, not `isMeta`, which the rule relies on.
- Not taken: a cap on how far back a record's last entry is looked for. Past a cap, a record not read would
  look like one where nothing was said. In real records the entry is within 500 KB of the end, always.

The first full suite run failed in one unrelated file (`bugfix-1871-cloud-identity.test.ts`, which waited
on late file-change reports); a sibling builder's test-only commit for it is cherry-picked here.

A command that restarts one architect is warranted, as a follow-up: the CLI's remove-then-add deletes the
row and with it the link to the conversation.

## Before the merge

The owner approved the PR, relayed by the architect, on the condition that main is merged in and Windows is
green on the final head. Main merged with no conflict; the PR's own change is line for line the same after
it. On the merged tree the fix's tests, the lineage, launch and view tests (256) and the scratch-Tower run
all pass. `porch approve` and the merge wait for the architect's read of this head and for its checks.

For whoever works on this next: file times say when a record was written, never when someone spoke. Claude
Code writes to records nobody speaks in any more, at a stop and at a resume.
