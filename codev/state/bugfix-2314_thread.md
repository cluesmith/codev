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
