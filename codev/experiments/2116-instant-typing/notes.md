# Experiment 2116: Instant typing in Tower's web terminal

**Status**: In Progress · **Date**: 2026-12-08

Brief: GitHub issue #2116 (eight questions, five rules for the run). Ruled an experiment by the
owner on 2026-12-08 ("RULED main-160: experiment").

## Goal

**Question.** Can Tower's web terminal make typing feel instant on a slow link by keeping the
person's text input, and its history, on the device?

**Candidates** (from the issue): **A** a local input line under the terminal (type and edit on the
device, Enter sends, history on the device, a draft that survives reload and a dropped connection);
**B** local echo (show each typed character at once, confirm it when the agent's output arrives);
**C** the screen kept on the device (on paper only).

### Hypotheses (written before anything was built or measured)

- **H0, today.** Key-to-paint today is bounded below by the round trip: its median at an added
  one-way delay *d* is at least `2d` above its median at `d = 0`. Keys pressed while the socket is
  down are lost.
- **H-A.** With A, key-to-paint does not depend on the link: median ≤ 34 ms (two 60 Hz frames) and
  p95 ≤ 50 ms at every added one-way delay (0, 100, 300, 600 ms) and during a drop; no character
  typed during a drop is lost; a draft survives a reload and a drop.
- **H-B.** With B, key-to-paint for the keys it predicts meets the same bound as A, and the
  predictions are right:
  - in a shell at a prompt, wrong or flickering predictions ≤ 1% of predicted keys;
  - in Claude Code's own input box (typing only, never submitting), wrong or flickering
    predictions ≤ 2% of predicted keys;
  - and it predicts at least 90% of the printable keys in the plain-text part of the corpus (a
    predictor that predicts nothing is never wrong, and is not a pass).

### Definitions (fixed now, used unchanged in the results)

- **Key-to-paint.** From the `keydown` event's timestamp to the first animation frame after the
  typed character is visible: for the terminal (today, B confirmed), after xterm's `onRender` for
  a screen that holds everything typed so far; for B's prediction, after the predicted glyph is in
  the page; for A, after the input box's `input` event. Measured in the page with
  `performance.now()`, real keyboard events from Playwright, one Chromium.
- **Wrong prediction.** A predicted glyph that was shown and then withdrawn because the agent's
  screen never showed that character at that cell.
- **Flickering prediction.** A predicted glyph that the agent's character confirmed at a
  *different* cell (it visibly jumps), or that was withdrawn and then reappeared.
- **Plain-text part of the corpus.** Letters, digits, spaces and ordinary punctuation typed at the
  end of the line, no cursor movement, no completion menu open.

### Success criteria → verdicts

| Verdict | Requires |
|---|---|
| A works | Every H-A bound holds in the measured runs |
| B holds in a shell | The key-to-paint bound, ≤ 1% wrong/flicker, ≥ 90% predicted |
| B holds against Claude Code | The key-to-paint bound, ≤ 2% wrong/flicker, ≥ 90% predicted |
| H0 confirmed | Today's median rises by ≥ 2d at each d, and keys typed during the drop are lost |

A bound missed in any measured condition fails that verdict; the write-up then says where.

## Scope

In: the eight questions of the issue; A as a flagged prototype on this branch; B as a flagged
prototype tried against a shell and against Claude Code's input box (typing only); C on paper.

Out: codex (the architect's ruling); shipping anything (the prototype stays on the branch); load
tests (one delay proxy, one browser, one scratch Tower); any real conversation text, account or
machine path in a fixture, screenshot or result.

## Approach

*(Design phase: next.)*

## Environment & Reproduction

*(Execute phase.)*

## Code

*(Execute phase.)*

## Results

*(Execute phase.)*

## What Worked / What Didn't

*(Analyze phase.)*

## Next Steps

*(Analyze phase.)*
