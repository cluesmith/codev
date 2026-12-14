# aspir-2303: a kept log of every decision and request

## Specify (2026-12-14)

Read the Attention routes and thread store (PR 2285), the approved spec and plan of 2296, and the specs of
2299 and 2294.

**Where this store meets 2296's.** 2296's plan compares through `towerRunningDecisions`, the same
`DecisionsParseCache` the landing page, the overview and `afx machine` read through. So the log records at
that shared read, and 2296 feeds it with no call of its own. No table is shared: 2296 holds digests, titles
and changes not yet told, deleted after 30 days; this holds the texts, rulings and times, for good. 2296
compares only while the Machine Manager is on and told of changes, so with it off the log still depends on
something reading.

Choices the spec makes, worth a look by anyone nearby:

- Each different text of an item is kept, not only the last. An id used again makes a new entry.
- A ruling given in chat never reaches Tower: only `main`'s closing line does. That line is kept, and such an
  item is listed as "closed".
- A list is recorded once the file has read the same for a second; the ruling route records at once.
- `afx workspace remove` keeps the log, under a key no folder can have, so a new workspace at the same path
  gets none of it. This changes the shipped rule, under which threads were deleted.
- `afx workspace export` carries it as an optional part of `rows.json`. An older Codev refuses an archive
  that has the part.

**Scope cut by the owner, same day**: "It does not have to be visible in the ui." The History group and every
page change are dropped. What is left is the record, `afx attention history` (with `--json`), `afx attention
show` for a closed item, and the workspace export. No page file changes, so this no longer meets 2294 or 2295,
and meets 2299 only at the migration number and the removal report.

**Built ahead, then back to porch in order.** The plan and phases 1 to 3 were written in the worktree while
pushing was on hold. Pushing is open again since 15:02 UTC, so porch's steps run in order from the spec, and
what the reviews ask for changes the work already written.

**A correction.** The spec says recording adds no read. It adds no read of the file, and one extra parse for
each changed file (none for an unchanged one): the shared cache drops the parts the log needs, and changing
what its `parse` returns would break the tests of 2296 that count its calls.
