# Phase 2 (record_reader) review, iteration 2: responses

The working-tree warning on the claude lane names files the builder changed while it ran (the codex fix
below). Both reviews read the tree of 410bd1f7f.

## Codex (REQUEST_CHANGES): taken

**Replacement could bypass R3.1's containment.** Taken. The reader checks containment each time it
opens the record, after opening, so there is no check-then-open race: the path must still resolve to
itself, pass `acceptReportedRecord` under the registry's Claude home (a new required option,
`claudeHome`), and name the same device and inode as the open file. Otherwise the file is closed
unread and `RecordNotContainedError` is thrown (the tail logs it once, by kind; followers have already
been reset). Windows read through their own handle were already held to the tail's checked identity,
so they inherit the check. Tests (POSIX, as they need links): the record replaced by a link leading
outside (nothing of it heard, and the record read again once it is back); the project folder replaced by
a link leading outside; the tail's log; a link to another record inside (refused: the path no longer
leads to itself); a file swapped in between the open and the check (through a pass-through `openSync`
hook); and a lease on a path outside the Claude home. All six fail without the check. The reader tests
and the 50 MB fixture now keep their records under `<home>/projects/<project>/`.

## Claude (APPROVE): notes

1. **The 200 ms assertion.** Kept: it is the plan's acceptance bound for SC1.8's Tower half. Measured
   9.5–12.3 ms alone and passing inside both full-suite check runs (load average about 6), so the margin
   is more than tenfold.
2. **`follow()` reads up to 8 MB before refusing too-far.** No change, as in iteration 1; noted for
   phase 3's measurements.
3. **Truncate-and-regrow within one poll is not detected.** Spec-literal (R3.5's signals are a smaller
   size or a new identity); Claude Code only appends. Recorded as a known corner for the PR.
4. **`permissionMode` read on user entries only.** Recorded for phase 9's contract check, before step 3
   relies on it.
5. **The registry's log latches grow for Tower's lifetime.** One short string per version and reason,
   and per session with a bad line; no change.
