# Phase 5, iteration 3: responses to review

Fixes in commit e1d1bdfe3.

## Codex (REQUEST_CHANGES): taken

**After a ruling, the new decisions read waited for the one already on its way.** Agreed. The old read's
answer was dropped by the generation guard, but `pumpDecisions()` would not start while it was open. So
a hung read held the list stale until its 10 s timeout. Now `decisionsChanged()` aborts the read on its
way and starts the new one at once. The module tracks the current read by its own `AbortController`,
so the aborted read's late settling cannot clear the new read's in-flight mark, and two decisions reads
are never open together. Tests in `siteReads.test.ts`:

- "reads at once after a ruling, aborting the read that started before it": the old read hangs; the new
  one starts with no time passing; the old answer is dropped if it still arrives; the new answer lands.
- "after a ruling, polls on from the new read and not from the aborted one": the next poll comes 2 s
  after the new read's answer.

The agents read is left as it was on purpose. A nudge does not abort it: nudges come in bursts, and
aborting on each would undo the one-read-per-second limit the plan requires.

## Claude (APPROVE)

- A harness not checked yet beside checked ones used to vanish from the line. It now reads
  "codex not known" (muted, its reason as the detail), per R1's rule that a figure that cannot be read
  says "not known". Tested.
- Two notes are for later phases and are recorded in the thread:
  - `/api/site` has no shape check, so a bad answer would blank the tab rather than one figure. The page
    guards it when it wires the machine line in (phase 8).
  - A workspace matched by its own name is not opened by the filter. R8c opens only the ancestors of a
    match; this gets a look by eye in phase 9's screenshots.

Checks after the fixes: the Site tests (11 files, 191 tests) pass; apps/web `tsc --noEmit` and the
type-check of the new test files are clean.
