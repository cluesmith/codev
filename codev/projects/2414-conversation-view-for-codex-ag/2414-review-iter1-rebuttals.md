# Spec 2414, review iteration 1: answers to the reviews

Codex asked for changes, for two process items. Claude approved, with five items to consider. I took
every point. The changes are in the commit "[Spec 2414] Answers to the PR reviews".

## Codex (REQUEST_CHANGES)

1. **SC10 is incomplete: run `dashboard-e2e.yml` on the gate head and record it.** Agreed. It is
   deliberately left until the gate head exists: porch requests the `pr` gate only after this round, and
   its commit moves the head. Once porch requests the gate, I dispatch the run on that head. When it
   passes, I name it in the PR body, tick SC10 in the review and tell the architect.
2. **Fill in the review's Review Phase section and update the PR's testing evidence.** Done: the review's
   `### Review Phase (Round 1)` records both reviews and what was done with each point. The PR body gains
   the dashboard run with SC10. SC12 stays with the verify phase, as the protocol orders it.

## Claude (APPROVE)

1. **A Stop on Codex's idle box holding text answered `box-holds-text`, whose words ("so the terminal
   does not show whether it is working") are false for Codex, and R5.2 says `not-working`.** Agreed, and
   checked in `keys.ts`. That refusal is Claude Code's: its box hides the working sign while it holds
   text. Codex shows `esc to interrupt` with text in its box (M4), so text and no sign means idle.
   - The input profile gains `workingShownWithText` (Claude Code false, Codex true), and `decideKey`
     refuses `not-working` when it is true.
   - `codex-line.test.ts` gains the two captured idle screens holding `hello wor` (`half-typed`,
     `esc-on-half-typed`). With Codex's field set back to false, both tests fail; restored, they pass.
   - `keys.ts`'s module comment had also kept the footer as Codex's only sign; it now names the
     `Working` row too.
   - Claude Code's decision and tests are unchanged.
2. **SC10 is open.** As Codex 1.
3. **`deliver-line.ts` says the lock is held under 2 s, which the resize quiet can exceed for Codex.**
   Agreed. The comment now states it. After a resize, a Codex line's look can wait up to 3 s more, so the
   lock can be held for about 5 s, and an operator behind it can answer `busy`. The comment says that
   R4.4 accepts this cost.
4. **The experiment's README still has the resize finding as first read.** Agreed. It now says the paste
   was not in the frame that ended the quiet, which drew the box empty, but in the next one, 2 ms later,
   and that the replay corrected the first reading.
5. **`verdict.clean && (bounded || !input.ruleBelowBox)` reads as redundant.** Taken: it is now
   `(!input.ruleBelowBox || bounded)`, the same condition, with the profile's choice first.

`arch.md`'s "Typing to Codex" bullet gains the Stop rule from item 1.
