# Spec 2120, specify iteration 1: response to reviews

Both reviewers asked for changes (codex, claude; high confidence). Every key issue was taken into the
spec except the three cuts listed at the end. Commit `9b25d4ab9`.

## codex

1. **Mixed-version detection racy (`seq` is not causal).** Agreed. R6.4 now specifies the causal probe:
   `input-subscribe` immediately followed by `ping`; a `pong` that arrives before any `input-mode` means
   the Tower does not support the input line. No timeout.
2. **Malformed `line` cannot be correlated.** Agreed. R6: `id` is an integer ≥ 1, strictly increasing
   per connection. A frame with no usable `id` gets the existing `error` control type
   (`{reason: "bad-line-frame"}`), nothing written, no `line-result`, connection kept. A usable `id`
   with bad fields, over 64 KiB, a non-increasing `id`, or a second pending line gets
   `line-result: rejected`.
3. **Setting scope vs storage key.** Agreed. R1.1 and R4.1 now say the setting is origin-wide (a local
   Tower has its own; every Tower behind one Codev Cloud origin shares one), and R4.4's clear-all is
   "every record with this feature's prefix on this origin".
4. **Cross-window conflict semantics.** Agreed. R4.6 now states ordinary `localStorage` semantics and
   nothing stronger: read fresh before each write, write in the same task; interleaved writes are
   last-write-wins; the stored draft is the last written; open boxes are not synced; a box loads the
   draft only on mount.
5. **Credential filter not testable; hidden field affordances.** Agreed. R4.3 now has a table of exact
   patterns (case, prefix boundary, lengths), adds `github_pat_`, `glpat-`, `ASIA`, `AIza`, JWT and
   `bearer`, and the assigned-secret pattern requires an 8+ character value with a digit (so prose
   like "token: refresh" is not excluded). Each pattern is tested with a match and a near miss. R5.3
   requires the masked field to turn off autocomplete, spellcheck, autocorrect and autocapitalisation
   and to suppress password-manager prompts as far as each browser allows.
6. **`input-mode` overpromises change reporting.** Agreed (claude made the same point). R5.2 adds a
   trigger: the box re-sends `input-subscribe` on focus and on its first keystroke after 2 s idle, and
   Tower samples on each, so a change with no output is caught one round trip after the first key.
   The wording is now "every observed change", and a change that reverts between samples is stated
   as unseen.
7. **R8 is a cut candidate.** Not cut. The architect asked for this section (the owner's question about
   a wrapper around the terminal). Trimmed instead: R8.1 lists the dependencies and leaves the
   interface's shape to the plan; the "no `@xterm/*` import in the box's modules" criterion stays.

## claude

1. **`busy` needs a new acquisition mode; the line's `SubmissionKind` is unnamed.** Agreed. R3.3 now
   says the line is a third kind of holder with a wait-then-abandon acquisition (2 s, then nothing
   written), explicitly *not* the existing ceiling, which writes unserialized at the same 2 s. Against
   each holder: deliveries are fully serialized (a queued or writing line makes them decline); an
   operator behind a line treats it as a delivery, and since a line is not counted as an operator the
   operator's ceiling stays armed; past that ceiling the line's result is `interrupted`. A test asserts
   no line ever takes the degraded path.
2. **R2's "interrupt always gets through" vs R3.6's ordering; the xterm stall.** Agreed. R3.10 exempts
   `^C` and terminal replies from per-connection ordering; a `^C` that lands inside the connection's
   line makes it `interrupted`. The stall on direct xterm typing after a line is now stated (typically
   50–130 ms, at most the 2 s wait plus the write). R2's Ctrl+C row now says "at once, ahead of anything
   pending".
3. **Mirror can be born torn; two criteria on one terminal.** Agreed. R3.5: bracketed when the mirror
   shows the mode on **or** the terminal runs claude/codex (the `writeStrategyForApp` floor), with the
   reason for two sources stated; a shell's readline re-enables the mode at each prompt, so its mirror
   heals. The mirror field is pinned by a test, as `cursorHidden` is. And for any other program
   without the mode, R3.6 makes multi-line text return `unbracketed` and need a confirming Enter (this
   also takes up the smaller point about multi-line not feeling like a paste). Confirmed line-by-line
   writes use 512-byte pieces 5 ms apart, not per-line pacing, so the 0.75 s bound holds.
4. **Sampling trigger undefined for a no-output termios change.** Agreed; same fix as codex 6. "Output
   settled" is now defined (new output, then 300 ms quiet), plus the typing trigger.
5. **No bound on pipelined lines.** Agreed. R3.9: one line in flight per connection. The box queues a
   second Entered line locally until the first result; Tower rejects a second pending `line`. A person
   sending lines one after another holds mail, as typing does today (R3.7).

Smaller points, all taken: record-level `w` timestamp for eviction and record expiry (R4.1, R4.2); no
auto-focus on tab switch under a coarse pointer (R1.3); the `AF_LOG_INPUT_SIGNAL` caveat is
cross-referenced from R5.3; R3.7 now says the `'submit'` trigger is emitted after the lock is
released, not from inside it via `handleUserInput`.

Cuts:
- **Alt+Enter: cut**, as suggested. Tab already hands text to the agent's composer.
- **Tab hand-off: kept.** It is how `/` and `@` completion work from the box (measured in the
  experiment); clicking into the terminal loses the text typed in the box.
- **Image paste into the box: kept.** Without it, pasting an image into the box silently does nothing;
  it reuses the existing upload route.
