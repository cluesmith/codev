# Spec 2141, review round 1: answers

Both reviewers asked for changes. Every point is taken except where said; the spec is revised in place.

## Codex

1. **R9 unspecified pending the measurement.** Agreed. Detail 10 now decides part two for every outcome
   of R9.0, per kind of ask (reaches PermissionRequest: R9 as approved; never asks: nothing to build;
   asks only in the terminal: stays the R9.9 card, a new issue for another channel; none reach it: part
   two builds nothing). The plan recommends part two as its own issue and pull request.
2. **Open questions 2–3 let the plan change R8.6 after approval.** Agreed. Detail 11 states the framing
   for each outcome of the measurement (R8.6 stands; typed instead; R8.6 stands with a note in the box),
   and decides the `@path` case outright (one trailing space). SC2.27 checks whichever holds on a real
   Claude Code.
3. **C4 lets Press Enter send another person's draft.** Agreed. Press Enter now needs the box to hold
   that line (or Claude Code's placeholder for it, when written as a paste); otherwise `not-ready` and
   Open terminal. SC2.20 covers it.
4. **A line emptied by sanitising could send a bare Enter.** Agreed. Detail 3: a line that is only white
   space after cleaning is not sent by the page and is `rejected` by Tower, nothing written; SC2.22 has
   the case.
5. **"Sent within a second of pressing Send" contradicts the lock and look waits.** Agreed. Desired State
   now says "Sending…" at once and "Sent" within a second of Tower writing it, with Tower's worst case
   (about 4 s, detail 7) stated.

## Claude

1. **R9 in scope but undecided.** Agreed; detail 10 (above). Took option (a) in the spec, so it is
   complete whichever way the work is split, and option (b) as the plan's recommendation.
2. **Details 4, 6, 7 have no criterion.** Agreed: SC2.24, SC2.25, SC2.26.
3. **A paste placeholder would leave long lines "not taken" with a double-submit button.** Agreed in part.
   The record of a delivered paste holds its text inside `<pasted_content>` (step 1's contract check
   asserts it), but a placeholder in the box or in a queue entry is possible. Detail 4 now matches a
   placeholder to the oldest pasted line waiting, and C4 makes Press Enter safe anyway: it writes nothing
   unless the box holds that line.
4. **C1 reinvents #1664's composer settle and may touch the render gate; "settled" undefined.** Taken as
   a request to define it and keep the gate untouched: detail 8 defines a settled reading by state (all
   output parsed, a whole frame with the cursor shown, no write in the last 300 ms) and says the render
   gate's classifier is used as it is, with message delivery and the mailbox's settling unchanged.
   Not taken: reusing `noteComposer`. Its rule is time-based (the region unchanged for 250 ms across
   readings), which adds a quarter second to every line and cannot be tested by cutting a recording at
   every byte; the cursor rule decides from one reading and is the one step 1's live card already relies
   on. Detail 8 says why.
5. **C1 lengthens the lock hold.** Agreed; detail 7 states it: at most 1 s of looking plus under 0.8 s of
   writing, so under 2 s; an operator behind a line stays within its unchanged 2 s ceiling, a delivery
   declines and retries as today. SC2.26 checks it.
6. **C3 does not cover an idle Claude Code the state still calls working.** Agreed. C3 now sends Esc only
   when a settled reading shows Claude Code working (detail 9); SC2.20 has the case.
7. **C1–C5 would ship unruled.** Not so in this run: the architect's brief holds the build until the
   owner's word on the plan, and the spec now says at its top that it goes to him with the plan because it
   changes the approved text.
8. **Minor points.** All taken: removed control characters are reported under the line (detail 3);
   detail 5 gives words for Press Enter and Clear it; `shift-tab` is `rejected` in this step; the R9
   citation is R9.0–R9.8 and R9.10; Desired State says lines are refused while a dialog is up, and why.

On the suggested cut of detail 4 and R8.11: kept. R8.11 is approved text, and without detail 4 a line
the page sent would show "Sent" beside its own queued copy for the rest of the turn.
