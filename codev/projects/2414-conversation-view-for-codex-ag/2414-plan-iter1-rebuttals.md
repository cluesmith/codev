# Spec 2414, plan iteration 1: answers to the reviews

Both reviews asked for changes. I took every point, with one choice between the reviewers on
`TerminalTyping`. The revised plan has five phases: the resize quiet is now its own phase.

## Codex (REQUEST_CHANGES)

1. **Phase 2 (now 3) cannot pass on its own.** Agreed. The Tower test expected Codex's profile while the
   table still said `input: false`. Tower's one source is now the harness definition:
   `inputProfileOfTerminal` returns `forAgent(agent)?.input`. Phase 4 flips the table and adds a test
   that every definition has a profile exactly when its row says `input: true`. Each phase now passes
   on its own.
2. **The Windows workflow is needed.** Agreed. `pty-session.ts` and `session-screen.ts` are the terminal
   layer. The plan now dispatches `windows.yml` on the branch, with its purpose, and links the run in
   the PR.
3. **Keep `TerminalTyping`.** Agreed. It stays, for a harness the table lists without input. No row
   reaches it once Codex's input is on. (Claude's review allowed either; keeping it costs nothing.)
4. **SC4's two-page case needs a named test.** Agreed. Phase 5's component test mounts two views on one
   agent; only the sender's gets the line back, and the other view gets no notice.

## Claude (REQUEST_CHANGES)

1. **Removing the typing line strips the start-up card's Open terminal.** Confirmed in `program.ts`,
   `StartupCard.tsx` and `spec-2136-conversation.test.ts:190`. Phase 4 sets `startupOpensTerminal` true
   for Codex (2410 had it false only because the line carried the button), and names `:190` and `:191`.
   `WaitingCard.tsx:43`'s button now showing on Codex tabs is named too: it is the way to an approval,
   which stays in the terminal. Its module comment is rewritten.
2. **Clear it's refusal would render Stop's notice, with a Clear it that loops.** Confirmed in
   `keyNotice`. Clear it gets its own refusal, `caret-not-at-end`, added to `KeyRefusal`. Its notice says
   "Not cleared: the cursor in the input box is not at its end.", with Open terminal and no Clear it.
3. **Claude Code's `/`-command list on Codex tabs.** Confirmed (`InputBox.tsx:693`,
   `CLAUDE_MENU_COMMANDS`). Decided: `ProgramWords.menuCommand` is per program, and Codex's is none, by
   R3.4 (a `/` line goes as written, as from the terminal). What a command opens there shows as Codex
   showing something, and the next line is refused `not-ready` with Open terminal. This is a risk row,
   and `/model` is tested as sent.
4. **The region-end false clean is now a measured layout.** Agreed, and measured further. In all 221
   located regions in the captures, the row the region ends at is the full-width rule Codex draws under
   its box. Codex's profile now has a rule-below guard: a box without that rule reads `none`, which
   refuses. A constructed screen in the documented shape tests it, and there is a risk row for it.
5. **Where `lastResizeAt` is set.** It is set in `applyGeometry`, where every committed resize goes, the
   repaint nudge's halves included: Codex goes quiet after each of those. A dropped resize sets nothing.
   `SessionScreen` resets `drawnSinceResize` only when the size changes, so a same-size commit starts no
   quiet.
6. **`CSI ?25h` may carry several parameters.** The handler tests that 25 is in the list, and the tests
   include `CSI ?1049;25h`. Why the cursor show and not "anything parsed": Codex writes start-up queries
   and titles outside frames, and its shown cursor ends each drawing frame (M5).
7. **The marker came from Claude Code's.** Now `boxText` reads `profile.gate.markerPattern`.
8. **The Enter delay needs no change.** Agreed, and stated: `LINE_ENTER_DELAY_MS` is already 80 ms.
9. **`workingAtSend` already exists.** Agreed. Condition 2 reads `Sent.turn.activity`. Only `turnSeen`
   is new, and it is kept because the served turn start goes null at idle.
10. **ISO against epoch.** Agreed. `Date.parse` on the record's timestamp, and a timestamp that does not
    parse refuses the return. It has its own test.
11. **Phase 1 too large.** Agreed. The resize quiet is now Phase 2, in the terminal layer with SC6.

**What can be cut:** `handBackNotice` keeps its words, because the hand-back never runs for Codex and so
never shows on a Codex tab. `TerminalTyping` stays (see Codex 3). It is no longer deleted, so no CSS
goes.
