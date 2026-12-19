# Spec 2414, specify iteration 1: answers to the reviews

Both reviews asked for changes. All of their points are taken but one factual claim, below. The spec as
revised is commit "[Spec 2414] Specification with multi-agent review".

## Codex (REQUEST_CHANGES)

1. **R5.4 does not correlate an unmatched line with the interrupt that should restore it.** Agreed.
   R5.4 now gives six conditions, every one needed: the line was written whole and does not start with
   `/`; the agent was not working when it was sent (a steer never comes back); it is the only line of
   that page on its anchor the record has not shown; the served state showed a turn start since the send
   and now shows the agent idle; after the line's anchor, the first prompt, reply or interrupt entry is an
   interrupt recorded at or after that turn's start (both times from the agent's machine); and it has not
   come back before. Everything else is left to the existing sent / not taken yet / cannot tell rules.
2. **Record-timeline tests for the edge cases.** Agreed: SC4 now names them: a line the record shows; a
   steer; an interrupt recorded before the line's turn started; an unrelated interrupt after a reply; two
   unmatched lines on one anchor; a `/` line Codex ran unrecorded; the page that did not send it (two
   pages on one agent); and a Stop from the terminal, which gives the line back as a page Stop does.

## Claude (REQUEST_CHANGES)

1. **Esc could answer Codex's approval "No" through Claude Code's `ask` rule.** Agreed, and checked:
   Codex's footer ends in "esc to cancel", which `ASK_FOOTER` matches; only the dialog words miss. R4.6
   now says a Codex reading never reports an ask, R8.2 lists ask recognition as the harness's, R5.3 says
   Stop is refused there by construction, and SC3 and the risks table name it.
2. **R3.4 ("Codex runs its command") was unmeasured.** Agreed: no capture had sent a `/` line. Measured
   now (two short runs, no model turn): a pasted `/new` runs; an unknown `/arch-init` gets "Unrecognized
   command" and stays in Codex's box with the cursor at its start. R3.4 states that outcome and what the
   page does (not taken yet; the next line refused with Clear it). **Not taken:** the claim that a pasted
   `/st` showed no popup. The capture shows Codex's command list, filtered to `/status`, `/statusline`,
   `/stop`; the row is now in M1.
3. **R4.1's hidden-cursor rule is looser than Claude Code's.** Agreed. A hidden-cursor reading now counts
   only on the screen Codex draws that way and leaves (its approval dialog), and then only to refuse; any
   other is a frame being drawn and is retried within the look.
4. **R3.1 contradicts the Issue #2260 Enter-alone case.** Agreed: Codex keeps it (a box holding exactly
   this line gets its Enter alone, after the `@` space when due). R3.1 and SC2 say so.
5. **The resize quiet (2.0 s) exceeds `BOX_LOOK_MS` (1 s) at a flip.** Agreed. A look that starts in the
   quiet waits for its end (Codex's next frame, or 3 s at most) and then looks as usual, the lock held
   meanwhile; a draft or line at a flip is written late rather than refused. SC6 covers it.
6. **R5.4 can double a line.** Agreed, and the second measurement made it sharper. The case named (a Stop
   in the terminal just before the line) is excluded by condition 5: that interrupt is recorded before
   the line's turn started. A steer, which Codex may run after an interrupt (#2427), is excluded by
   condition 2. R5.4 also says what happens if a returned line's prompt still shows up: it is drawn as
   the record's prompt, and the box's text is the person's.
7. **SC8 cannot hold literally.** Agreed. SC8 now allows word constants to become functions of the
   program's name with Claude Code's text unchanged, and names the Codex no-box tests that change
   (`codex-tab.test.tsx`, `codex.scenarios.ts`, the line channel's refusal tests).

Minor points, all taken: `input-ready`'s images and drafts follow the harness (R8.1); M1 has the `/st`
row; M4 says a Stop in the footer's brief gap is refused and can be pressed again.

**"What can be cut" (R5.4):** kept. Without it the stopped line does not fall to "not taken yet": a turn
did start, so the page would go on drawing the line as sent though Codex never had it. The Open
Questions say so.

One more change came from the second measurement: with the cursor at the text's start, Claude Code's
Clear it keys (Ctrl+U, Backspace) do nothing. Clear it on Codex now leads with Ctrl+E (R6.2), and refuses
a cursor a person moved above the box's last row.
