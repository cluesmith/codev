# Plan: Conversation view for Codex agents: type and send from the page

**Specification**: [codev/specs/2414-conversation-view-for-codex-ag.md](../specs/2414-conversation-view-for-codex-ag.md)

## Executive Summary

The spec's Approach 1: Spec 2141's line path, with what differs between Claude Code and Codex held per
harness. Today that path is Claude Code's alone in two places:

- **Tower's gate.** Tower takes lines only for terminals `isClaudeCodeTerminal` accepts
  (`conversation/tower.ts:438`, wired in `tower-websocket.ts:151`).
- **The box reading.** It hard-codes `CLAUDE_PROFILE` and Claude Code's screen rules
  (`input/composer.ts:136-137`, and `boxText`'s marker from `live/contract.ts:104`).

The page draws the box only where the harness table says `input: true` (`AgentPane.tsx:152`,
`ConversationView.tsx:440`).

The plan adds one **input profile** per harness, carried by the harness definition (Spec 2410's seam,
`harnesses/types.ts`). The line path reads every harness fact from it:

- the screen profile and marker;
- how working shows;
- whether a screen can be an ask;
- which hidden-cursor screens count;
- what bounds the box;
- the paste rule and its placeholder;
- Clear it's leading key;
- the resize quiet;
- whether the box hand-back runs.

Claude Code's profile keeps every rule it has today. Codex's holds the measured facts (M1–M5).

Then the harness table turns Codex's `input` on. The page's words and its `/`-command rule follow the
tab's program. Last, the page gives back a line stopped before Codex recorded it (R5.4).

Five phases, each one commit on this branch, in dependency order:

1. Tower reads Codex's box.
2. Tower waits out a resize's quiet.
3. Tower writes lines, keys and drafts to the box.
4. The page shows the box on Codex tabs.
5. The stopped line comes back.

The profile is a required value: no function defaults to Claude Code's. A caller that forgets it fails at
build time (production code is typechecked), or at once in a test. It never silently reads Codex as
Claude Code. So the Claude Code tests' calls and fake sessions gain Claude Code's profile: a mechanical
edit, with no assertion changed. The spec's SC8 is amended to allow exactly that.

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "phase_1", "title": "Codex's box, read: the input profile per harness"},
    {"id": "phase_2", "title": "A resize's quiet, waited out"},
    {"id": "phase_3", "title": "Lines, keys and drafts into Codex's box"},
    {"id": "phase_4", "title": "The box on a Codex tab"},
    {"id": "phase_5", "title": "A line stopped before Codex recorded it comes back"}
  ]
}
```

## Phase Breakdown

### Phase 1: Codex's box, read: the input profile per harness

**Dependencies**: None

#### Objective

A settled reading of Codex's box that is as trustworthy as Claude Code's:

- empty, text or none;
- working or not;
- never an ask;
- never empty while Codex's box holds text.

It is proven on the captured Codex sessions, cut at every byte, with Claude Code's readings unchanged.

#### Files to Create / Modify

- `packages/types/src/conversation-input.ts`:
  - Add Codex's paste placeholder, `CODEX_PASTE_PLACEHOLDER = /^\[Pasted Content \d+ chars\]$/u`, and
    its box form for `readableDraft`.
  - Add `CODEX_PASTE_SHOWN_PAST_CHARS = 1000`. M1: 1,000 characters show as text, 1,001 as the
    placeholder. Counted in code points.
  - Claude Code's `PASTE_PLACEHOLDER` and `BOX_PLACEHOLDER` stay as they are.
- `packages/codev/src/agent-farm/servers/conversation/input/profiles.ts` (new): the `InputProfile` type,
  `CLAUDE_INPUT` and `CODEX_INPUT`. The fields:
  - `name`: the program's name, for refusals and the log.
  - `gate`: `CLAUDE_PROFILE` or `CODEX_PROFILE`. The box's marker is read from `gate.markerPattern`, by
    `boxText` too, not from `live/contract.ts`'s Claude Code marker.
  - `working(lines, markerRow, endRow)`. Claude Code's is `workingAround` as it is. Codex's is the
    footer `esc to interrupt` under the box only (R4.3).
  - `askOn(lines)`. Claude Code's is `askDialogOn`; Codex's is always false (R4.6).
  - `hiddenCountsOn(lines, reading)`. Claude Code's rule is as it is: a recognised screen, an ask or a
    panel. Codex's counts only its approval dialog: `Would you like to …` above `Press enter to confirm
    or esc to cancel` (R4.1).
  - `ruleBelowBox`: Codex true. A located box counts only when the row its region ends at is the
    full-width rule Codex draws under its box. Without the rule, the reading is `none`, which refuses.
    Measured: the rule is there in all 221 of the captures' located regions. This closes the false clean
    that `gate-profiles.ts:57-63` warns of: an empty first row, then a two-space-indented row starting
    `~/` or `gpt-`, which M1 shows is Codex's continuation layout.
  - `pastePlaceholder` and `boxPlaceholder`.
  - `alwaysPasted`: Codex true (R3.2).
  - `shownAsPlaceholder(text)`. Claude Code's is `lineIsPasted`. Codex's is more than 1,000 code
    points.
  - `clearLead`. Claude Code's is `[]`; Codex's is `['\x05']`, Ctrl+E (R6.2).
  - `clearNeedsLastRow`: Codex true.
  - `resizeQuietMs`. Claude Code's is 0; Codex's is 3000 (used in Phase 2).
  - `handBack`. Claude Code's is true; Codex's is false (R5.5).
- `packages/codev/src/agent-farm/servers/conversation/harnesses/types.ts`: `HarnessDefinition` gains
  `readonly input: InputProfile | null`. `harnesses/claude.ts` sets `CLAUDE_INPUT`;
  `harnesses/codex/definition.ts` sets `CODEX_INPUT`.
- `input/composer.ts`:
  - `BoxSession` gains `input: InputProfile`. `readBox` takes every rule above from `session.input`.
  - The text reading gains `caretOnLastRow` beside `caretAtEnd` (computed in `textFacts`).
  - `readableDraft` and `holdsLine` take the profile for their placeholder. `holdsLine` matches a paste
    placeholder only when `line.pasted`, which the caller sets from `shownAsPlaceholder`.
  - The module comment is rewritten for two harnesses.
- `input/__tests__/codex-captures/` (new): the nine scrubbed `raw-*.jsonl.gz` from
  `codev/experiments/2414-codex-input-measurements/results/`, copied byte for byte, with a README naming
  their source. Tests read their package's own copy, as `live/__tests__/captures/` is read.
- `input/__tests__/codex-replay.ts` (new): loads a capture (lines of `{t, who, o|i, mark}`, base64).
  It feeds Codex's output into a `SessionScreen` at the recorded size and reads with `CODEX_INPUT`, as
  `replay.ts` does for Claude Code: one character at a time where the cursor is shown, once at the end
  of each hidden stretch. It keeps the marks, so each test names the moment it checks.
- `input/__tests__/codex-box.test.ts` (new).
- The Claude Code tests that build a `BoxSession` or call `readBox`, `readBoxBack`, `readableDraft` or
  `holdsLine` gain `input: CLAUDE_INPUT` or the profile argument, with no assertion changed. They are
  `composer.test.ts`, `box-back.test.ts`, `deliver-line.test.ts`, `draft.test.ts`,
  `image-placeholders.test.ts`, `replay.ts` and `image-box.ts`.

#### Deliverables

- [ ] Codex's box read per R4.1–R4.3 and R4.5–R4.6, through the profile, with no `isClaudeCode` branch.
- [ ] The rule-below guard for Codex.
- [ ] The captures in the package, with a loader.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] No Codex reading of the captured approval dialog is an ask (SC3's reading part). It reads `none`,
      counted with the cursor hidden.
- [ ] No reading anywhere in the captures is an empty box while Codex's box holds text. A constructed
      screen in the documented false-clean shape reads `none`.
- [ ] SC8: every existing Claude Code test passes with only the mechanical profile edits.
- [ ] `pnpm build` and the package's tests pass.

#### Test Plan

`codex-box.test.ts` runs on the captures, every byte cut where 2141's tests cut. Each check names its
capture and mark.

- **Empty:** the idle box (`box`), and after `/new` (`slash-2`).
- **Text**, for each of these:
  - typed `hello wor`;
  - two pasted rows, the continuation indent taken off;
  - the 1,000-character paste, read as text;
  - the 1,001-character paste, read as `[Pasted Content 1001 chars]`, with `readableDraft` null;
  - `[Image #1]` for each of the four image types (`images`);
  - `/`, `/st` and the `@READ` popup (`edges`), never empty;
  - the unknown command (`slash-1`): text `/arch-init`, `caretAtEnd` false, `caretOnLastRow` true.
- **None, not an ask:** the approval dialog (`approval`), with the cursor hidden.
- **Working** (footer `esc to interrupt`): through each captured turn, with the box empty and with
  `half typ`. Idle after each turn ends, and after `esc again to edit previous message`.
- **Unsettled `drawing`:** inside every hidden stretch but the approval dialog's.
- **One pass over every cut:** never an empty box while the box holds text.
- **A constructed screen:** Codex's idle frame with the box rows replaced by an empty first row and
  `  ~/notes`, then `  gpt-5 notes`. It reads `none` with `CODEX_INPUT`, and the gate alone reads it
  clean. The test shows both.

No test launches Codex: the captures stand in for it (SC9).

### Phase 2: A resize's quiet, waited out

**Dependencies**: Phase 1 (the profile's `resizeQuietMs`)

#### Objective

R4.4. After a committed resize, a Codex reading counts only once Codex has drawn a frame, or 3 s have
passed. A look that starts in the quiet waits for its end, so a line or draft put at a flip is written
late rather than refused. Claude Code's quiet is 0, so nothing changes for it.

#### Files to Create / Modify

- `packages/codev/src/terminal/pty-session.ts`: `lastResizeAt` is set on `this.clock()` (as
  `lastInputAt` is) where a resize is committed to the process: in `applyGeometry`, the path every
  committed resize takes. That covers the attach re-assert and the repaint nudge's shrink and restore,
  each a real resize Codex goes quiet after. A resize dropped before the process exists commits nothing
  and sets nothing.
- `packages/codev/src/terminal/session-screen.ts`: `drawnSinceResize`.
  - `resize()` sets it false only when the size changes, past the existing unchanged-size return at
    `:189`. A same-size commit leaves it as it was, so it starts no quiet.
  - The parser sets it true at a `CSI ? … h` whose parameters include 25: one more handler beside the
    erase counters at `:142`, testing the parameter list, since DECSET can carry several.
  - The cursor show, not "any output parsed since", because Codex writes start-up queries and window
    titles outside its frames (M5). Its shown cursor ends each drawing frame.
- `input/composer.ts`:
  - `BoxSession` gains `lastResizeAt`.
  - New unsettled reason `'resize'`: when `resizeQuietMs > 0`, `now - lastResizeAt < resizeQuietMs` and
    not `drawnSinceResize`.
  - `lookForSettledBox`: a reading unsettled for `'resize'` moves the look's end to the quiet's end plus
    `BOX_LOOK_MS`, so the look runs at most 3 s longer.
- Tests:
  - `session-screen.test.ts`, `pty-session-resize.test.ts`: new cases.
  - `codex-box.test.ts`: the resize cases.
  - The Claude Code fake sessions gain `lastResizeAt: 0` (mechanical).

#### Deliverables

- [ ] `lastResizeAt` and `drawnSinceResize`; the `'resize'` reason; the longer look.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] SC6: a reading within a resize's quiet is unsettled; the next frame settles it; a look started in
      the quiet waits for it and then reads.
- [ ] A Claude Code session never reads `'resize'`.

#### Test Plan

- **`codex-box.test.ts`, on the `edges` capture:** from the 120→40 resize (`narrow-idle`) until Codex's
  next frame, readings are unsettled `'resize'`. They settle at that frame, 2.0 s after the resize.
- **Fake clock and session:** the 3 s cap, and a look started 0.5 s into the quiet that writes at the
  frame.
- **`session-screen`:** `drawnSinceResize` falls on a resize that changes the size and not on one that
  does not. It rises at `CSI ?25h` and at `CSI ?1049;25h`, and not at `CSI ?2004h`.
- **`pty-session`:** `lastResizeAt` moves on a committed resize and on each half of a repaint nudge,
  and not on a dropped one.

### Phase 3: Lines, keys and drafts into Codex's box

**Dependencies**: Phase 1, Phase 2

#### Objective

Tower takes a Codex terminal's lines, keys and drafts from the view through the same line channel. Each
is written only on a settled reading of an empty box (or, for Press Enter, of the box holding the line),
under the per-terminal lock, framed as Codex takes it (R3, R5.1–R5.3, R5.5, R6, R7, R8.1).

#### Files to Create / Modify

- `input/deliver-line.ts`:
  - `frameLine` and `frameDraft` take the profile. With `alwaysPasted`, a line is one bracketed paste
    whatever its length (R3.2).
  - Enter stays `LINE_ENTER_DELAY_MS` after the last piece. That is already 80 ms
    (`deliver-line.test.ts:131`), so no constant changes.
  - The `@` space (R3.3) and Issue #2260's Enter-alone case (`holdsDraft`, R3.1) are unchanged and run
    for both harnesses.
  - `takeBack` uses the profile's clear keys.
- `input/clear-box.ts`: `clearKeys(rows, profile)` returns `profile.clearLead`, then Claude Code's keys
  (R6.2). Claude Code's keys are unchanged.
- `packages/types/src/conversation-input.ts`: `KeyRefusal` gains `caret-not-at-end`.
- `input/keys.ts`:
  - `decideKey`, Clear it: with `clearNeedsLastRow` and the caret off the box's last row, it refuses
    `caret-not-at-end`, its own refusal, never Stop's `box-holds-text`.
  - Stop's decision is unchanged in code. A Codex reading is never an ask, so the approval dialog
    refuses `no-box` (R5.3).
  - `pressKey` gives `holdsLine` the profile.
- `apps/web/src/conversation/input/notices.ts`: `keyNotice` gets the `caret-not-at-end` branch, "Not
  cleared: the cursor in the input box is not at its end.", with Open terminal and no Clear it. It is
  named by the program in Phase 4, with the rest.
- `input/draft.ts`:
  - `decideTake`'s clear keys and `readableDraft` come from the profile.
  - With `clearNeedsLastRow`, it refuses `not-cleared` when the caret is off the last row. Claude Code's
    `caretAtEnd` test stays.
  - `putDraft` frames by the profile: one paste for Codex.
- `input/line-channel.ts`:
  - `LineChannelDeps.isClaudeCode()` becomes `input(): InputProfile | null`: the terminal's harness's
    profile, or null when its agent takes no input. A throw still counts as no.
  - Refusals name the terminal's program, or say no agent of a harness that takes input.
  - `input-ready` says `images: true` and `drafts: true` whenever the profile is not null (R8.1).
  - `lastLine.pasted` comes from `profile.shownAsPlaceholder(text)`.
  - The Stop watch (`watchHandBack`) runs only with `profile.handBack`.
  - The module comment covers two harnesses.
- `conversation/tower.ts`: `isClaudeCodeTerminal` becomes `inputProfileOfTerminal(terminalId, scope)`.
  - It finds the agent as now and returns `towerHarnesses().forAgent(agent)?.input ?? null`. Tower's
    one source is the definition.
  - A Codex Machine Manager is a kind Codex's definition does not serve, so it gets null (R1.2). A shell
    gets null.
  - Phase 4 adds the test that the definitions and the types table agree.
  - The interrupt watch is already off for Codex (`tower.ts:215`) and stays unchanged.
- `tower-websocket.ts:149-151`: passes `input: () => inputProfileOfTerminal(session.id, scope)`.
- Tests:
  - `input/__tests__/codex-line.test.ts` (new).
  - `line-channel.test.ts` and `tower-websocket-line.test.ts`: `isClaudeCode` becomes `input`, the "not
    Claude Code" cases become "no input profile", and Codex cases are added.
  - `notices.test.ts`: the new refusal's notice.
  - `deliver-line.test.ts`, `keys.test.ts`, `draft.test.ts`, `clean-line.test.ts`,
    `stop-cancels.test.ts`, `open-panel.test.ts`: the profile argument (mechanical).

#### Deliverables

- [ ] Lines, Stop, Press Enter, Clear it, take and put for Codex, by the profile.
- [ ] The line channel and Tower gate on the harness's input profile; `input-ready` follows it.
- [ ] Clear it's own refusal and notice.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] SC2, on the captured screens:
  - a Codex line is one bracketed paste and Enter 80 ms later, written only after a settled empty
    reading, inside a `'line'` hold;
  - other text in the box (`composer-busy`) or no box (`not-ready`) refuses it, with nothing written;
  - a box holding exactly the line gets Enter alone;
  - a hidden-cursor frame is retried, not refused.
- [ ] SC3: Stop writes Esc only on a reading with `esc to interrupt`. It refuses on the idle box, after
      `esc again to edit previous message`, and on the approval dialog.
- [ ] SC5: Press Enter, Clear it, take, put and images on the captured screens behave as R3, R6 and R7
      say. Clear it empties the unknown command's box (Ctrl+E first). It refuses a caret above the last
      row with `caret-not-at-end`, and that notice offers no Clear it.
- [ ] A Codex Machine Manager's terminal and a shell get no profile (R1.2).
- [ ] SC8: Claude Code's frames, keys and answers are byte-identical to before (the existing tests, with
      only the mechanical profile edits).

#### Test Plan

`codex-line.test.ts` drives `deliverLine`, `pressKey`, `takeDraft` and `putDraft` against a fake session.
The fake's `SessionScreen` is fed captured Codex output up to a chosen mark, under a fake clock, and it
records every write.

- **Lines:**
  - Idle box: one bracketed paste, then `\r` 80 ms after it, inside a `'line'` hold
    (`holdSessionToRead` spied, as `deliver-line.test.ts` does). A line of 5,000 bytes is still one
    paste.
  - `look at @READ` gains the space.
  - `hello wor` in the box refuses `composer-busy`; the approval dialog refuses `not-ready`; the box
    holding exactly the line gets `\r` alone.
  - A line with an image pastes its path, waits for `[Image #1]` (`images`), then writes the text and
    Enter.
- **Stop:** the working box gets `\x1b`. The idle box refuses `not-working`, the approval dialog
  `no-box`. No hand-back watch runs: the `watch` dependency is never called.
- **Press Enter:** on `[Pasted Content 1659 chars]` with a 1,659-character last line, `\r`. On other
  text, `not-the-line`.
- **Clear it:**
  - `slash-1`'s box: `\x05` then `\x15`.
  - Three pasted rows: `\x05 \x15 \x7f\x15 \x7f\x15`.
  - Caret moved up (a fake screen): refuses `caret-not-at-end`.
- **Drafts:** take reads `hello wor` whole and empties it with Ctrl+E first; it refuses the placeholder
  box as unreadable. A put of a short draft is one paste with no Enter.

`line-channel.test.ts` gains:

- `input-ready` `{ drafts: true, images: true }` for a Codex profile, and `{}` for none;
- a Codex line reaching `deliver` with the Codex profile;
- the refusal naming the program.

`tower-websocket-line.test.ts` uses the real `inputProfileOfTerminal` over stubbed agents. A Claude Code
architect gets Claude Code's profile; a Claude Code Machine Manager keeps Claude Code's (unchanged). A
Codex builder gets Codex's; a Codex Machine Manager and a shell get null.

### Phase 4: The box on a Codex tab

**Dependencies**: Phase 3

#### Objective

The page shows a Codex tab the same box a Claude Code tab has, with every word naming the tab's program
and Claude Code's `/`-command rule not applied to Codex (R1, R2, R3.4, R3.7, R7.2).

#### Files to Create / Modify

- `packages/types/src/harnesses.ts`: Codex's row becomes `input: true`, and its comment is updated.
- `packages/codev/src/agent-farm/servers/conversation/__tests__/harness-seam.test.ts`: every definition
  has an input profile exactly when its row in `CONVERSATION_HARNESSES` says `input: true` (one source,
  checked).
- `apps/web/src/conversation/program.ts`:
  - `ProgramWords` gains four fields:
    - `pastedNote`: Claude Code's "Reaches Claude Code as pasted text"; Codex's null, since Codex
      records the text itself (R2.2).
    - `staysAsPlaceholder(text)`: Claude Code's `lineIsPasted`; Codex's more than
      `CODEX_PASTE_SHOWN_PAST_CHARS` code points (R7.2).
    - `matchesAsPaste(text)`: Claude Code's `lineIsPasted`; Codex's false (R3.7).
    - `menuCommand(text)`: Claude Code's `menuCommand` (`CLAUDE_MENU_COMMANDS`); Codex's none (R3.4: a
      `/` line goes as written, as from the terminal). What a command opens in Codex's terminal then
      shows as Codex showing something there: the next line is refused `not-ready`, with Open terminal.
      Claude Code's list is never applied to another program.
  - `startupOpensTerminal` becomes true for Codex. 2410 set it false only because the line in the box's
    place carried the button (`StartupCard.tsx:4`); with the box there, the card carries its own again.
- `apps/web/src/conversation/cards/WaitingCard.tsx`: its Open terminal now shows on Codex tabs, through
  the existing `harness.capabilities.input` test (`:43`). It is the way to an approval, which stays in
  the terminal. The module comment is rewritten to say so.
- `apps/web/src/conversation/input/drafts.ts`, `notices.ts`, `pending.ts`, `attachments.ts`: every
  constant naming Claude Code that can show on a Codex tab becomes a function of the program's name,
  with the same Claude Code text (SC8). Callers pass `program.harness.name`.
  - `drafts.ts`: `UNREADABLE_TEXT`, `STILL_THERE_TEXT`, `PUT_TEXT`, `TO_HISTORY_TEXT`, the differs text,
    `PASTED_STAYS`, and the put and take effects' texts.
  - `notices.ts`: the cause table, the key refusals and `DROPPED_WITH_IMAGES`. `handBackNotice` is left
    as it is: the hand-back never runs for Codex, so it never shows on a Codex tab.
  - `pending.ts`: `NOT_TAKEN_WORD` and `CANNOT_TELL_WORD`.
  - `attachments.ts`: the type refusal.
- `apps/web/src/conversation/input/InputBox.tsx`: takes the tab's `ProgramWords` from `ProgramContext`,
  which `ConversationView` provides (`:159`). It uses them for:
  - the notices above;
  - the pasted note (`pastedNote`, shown only when not null);
  - the draft put's placeholder rule (`staysAsPlaceholder`);
  - the `/`-command refusal (`menuCommand`, at `:693`).

  No new control and no new style (R2.2, R2.3).
- `apps/web/src/conversation/ConversationView.tsx`: `noteSent` sets `pasted` from
  `program.matchesAsPaste`. `TerminalTyping` is kept as it is, for a harness the table lists without
  input; with Codex's input on, no row reaches it now. The selected tab is never changed by sending or
  stopping, as for Claude Code (R2.4); SC11's test proves it.
- `apps/web/src/components/AgentPane.tsx`: no change. `input` now reads true for Codex, so the link is
  lent (`AgentPane.tsx:152`, `:197`).
- Tests:
  - `apps/web/__tests__/conversation/codex-tab.test.tsx`:
    - the no-box test becomes "the box, Send, Stop while working, attach; no typing line";
    - the start-up and waiting cards have one Open terminal each;
    - Codex's words are checked in each notice the box can show;
    - `/model` and `/status` are sent, not refused.
  - `apps/web/__tests__/conversation/input/*.test.ts(x)`: the constants become calls with
    `'Claude Code'` (mechanical, same texts).
  - `apps/web/playwright/conversation/codex.scenarios.ts`:
    - SC-PAGE-1 now expects the box, and `line-hello` and `ping` on the terminal's connection;
    - a new scenario covers a line, Stop, a refused line and the tab staying selected, at phone and
      desktop sizes.
  - `packages/codev/src/agent-farm/__tests__/e2e/spec-2136-conversation.test.ts:190-191`: one Open
    terminal (now the start-up card's), and the box in place of the typing line.

#### Deliverables

- [ ] Codex's `input: true`; the box on Codex tabs; the words name the program.
- [ ] The pasted note, the draft-put rule, sent-line matching and the `/`-command rule by the program.
- [ ] The start-up and waiting cards' Open terminal on Codex tabs.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] SC1: a Codex tab shows the same box in the same place, and no "Codex takes typing in its
      terminal.". Screenshots at 390 px, then 1280 px, go in the review folder at the gate.
- [ ] SC7: every notice and word on a Codex tab's box names Codex; none names Claude Code.
- [ ] SC11: sending, stopping and a notice's buttons leave the selected tab unchanged.
- [ ] SC8: every Claude Code page test passes with only the constant-to-call edit.
- [ ] Every Open terminal a Codex tab had before is still reachable: the start-up card's, and the
      waiting card's.
- [ ] `pnpm build`, the web unit tests and the Playwright conversation scenarios pass locally.

#### Test Plan

Unit tests (vitest, jsdom) in `codex-tab.test.tsx`:

- **The box:**
  - it is present;
  - Send works once there is text;
  - Stop shows while the served state is working, and is off while it is needs-input.
- **Notices:** each refusal's notice (`composer-busy`, `not-ready`, `image-not-attached`,
  `caret-not-at-end`) says "Codex".
- **Drafts:** a 1,200-character draft stays in the page on a flip, with Codex's words; a 900-character
  draft is put.
- **Words:** the pasted note is never shown.
- **Commands:** `/model` goes as a line.
- **Cards:** each card has its Open terminal.

A words test lists every Claude-named function. It checks that its Codex text contains "Codex" and not
"Claude".

Playwright runs against the fake Tower of `fake-pty-socket.ts`, which answers `line-hello` for any tab.
In `codex.scenarios.ts`, at phone and desktop sizes:

- the box on the flipped Codex tab;
- a line written and reaching the PTY;
- a scripted `composer-busy` and its notice;
- Stop's key frame;
- the selected tab unchanged after each.

### Phase 5: A line stopped before Codex recorded it comes back

**Dependencies**: Phase 4

#### Objective

A line the page sent, stopped before Codex recorded it, comes back into that page's box with its images.
That happens under R5.4's six conditions and in no other case. A Stop from the terminal counts the same.

#### Files to Create / Modify

- `apps/web/src/conversation/input/pending.ts`: `stoppedLines(lines, seen, entries, facts)`, pure. It
  returns the keys of the lines that come back. Each condition is one named check:
  1. The line is written whole (`progress === 'written'`) and does not start with `/`.
  2. It was sent while the agent was not working: the existing `Sent.turn.activity` at the send
     (`ConversationView.tsx:199`) is not `'working'`.
  3. It is the only line of this page on its anchor that the record has not shown (`seen: 'no'`).
  4. A turn start was seen since it was sent (`turnSeen`, below), and the agent is not working now.
  5. After its anchor, the first record entry that is a prompt, a reply or an interrupt marker is an
     interrupt (`system`, `interrupted`). Its timestamp, parsed from the record's ISO string
     (`Date.parse`), is at or after `turnSeen`. A timestamp that does not parse makes this check fail,
     and nothing comes back.
  6. It has not come back before.
- `apps/web/src/conversation/ConversationView.tsx` (`useSentLines`):
  - Each `Sent` gains `turnSeen`: the first served `turnStart` that is not null and differs from
    `Sent.turn.turnStart`. It is kept, not read later, since the served value goes null at idle
    (`agent-state/store.ts:150`).
  - On each render, for a harness whose words say it takes no hand-back, `stoppedLines` runs and its
    result goes to the box. That property is held on `ProgramWords` as `returnsStopped: true` for
    Codex, so no harness id is compared.
  - A line that came back is marked, and never comes back twice.
- `apps/web/src/conversation/input/InputBox.tsx`: `stoppedBack(line)` does what a returned line already
  gets:
  - it puts the text into an empty box, or into the typing history when the box holds other text;
  - it brings the images back from the page's copies (`bringBack`);
  - it calls `channel.dismiss(key)`;
  - it shows `returnedNotice` with a `stopped` cause: "Stopped before Codex took it." and where the text
    went.

  No new control.
- `apps/web/src/conversation/input/notices.ts`: the `stopped` cause, named by the program.
- `apps/web/__tests__/conversation/fixtures/codex-early.ts` (new): the `early` session's record timeline
  from `results/records.json`, as entries the allowlist would give: a `task_started` with no prompt,
  then `turn_aborted`.
- `apps/web/__tests__/conversation/input/stopped.test.ts` (new).

#### Deliverables

- [ ] `stoppedLines` with R5.4's six conditions.
- [ ] `turnSeen` kept per sent line; the line back in the box with its images, and the notice.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] SC4: the line comes back, with its images, once the agent is idle, on the captured early-stop
      timeline. None comes back for any of these:
      - a line whose prompt the record shows;
      - a line written while the agent worked (a steer);
      - an interrupt recorded before the line's turn started;
      - an unrelated interrupt after a reply;
      - two unmatched lines on one anchor;
      - a `/` line Codex ran unrecorded;
      - the page that did not send it (two pages on one agent).

      A terminal Stop (the same record, no page Stop) gives the line back too.
- [ ] A line that came back and whose prompt then shows is drawn as the record's prompt; the box's text
      is left to the person.
- [ ] Every existing `pending.ts` test passes (SC8).

#### Test Plan

`stopped.test.ts` is pure. It runs on the captured `early` timeline and on timelines built from it.

- **One test per condition:** each breaks exactly that one condition and expects no return. That
  includes an unparseable timestamp.
- **The positive case:** it returns the key once; a second run returns nothing (condition 6).
- **A terminal Stop:** the same record with no key pressed.

A component test in `codex-tab.test.tsx` mounts **two** views on the same agent and feed, and only the
first sends. It feeds the served state (idle → working with a new `turnStart` → idle) and the early
timeline. It checks:

- the first view's box gets the text, then the image, back;
- its notice says Codex;
- the line has left its list;
- the second view's box stays empty, with no notice.

## Spec amendment (already made)

SC8 said the Claude Code tests change "only where a word constant becomes a function of the program's
name". The profile is required, never defaulted, so their calls and fake sessions also gain Claude Code's
profile. SC8 now allows that too, with no assertion about Claude Code changed. The behavioural promise is
unchanged: what Claude Code tabs do, write and say stays as before.

## Build, packaging and CI

- **Dependencies:** none new.
- **Fixtures:** the captures are package test fixtures, about 90 KB gzipped, and are not shipped:
  `packages/codev` publishes `dist`, `bin`, `skeleton`, `templates`, `dashboard-dist` and
  `scripts/forge`, never `src/**/__tests__`.
- **Build order:** `packages/types` builds first, as now. `apps/web` and `packages/codev` read the new
  exports through the workspace.
- **Dashboard bundle:** `packages/codev/dashboard-dist` (untracked) is rebuilt by `pnpm build` as now.
- **CI:** it runs the vitest suites.
- **Browser suite:** the dashboard browser suite (`dashboard-e2e.yml`) is dispatched once on the gate
  head (SC10), and the run is named in the PR.
- **Windows:** the change touches the terminal layer (`pty-session.ts`, `session-screen.ts`). So the
  on-demand Windows workflow is dispatched on the branch and its run linked in the PR:
  `gh workflow run windows.yml --ref builder/aspir-2414 -f purpose='terminal resize quiet: PtySession
  lastResizeAt, SessionScreen drawnSinceResize' -f suites=true`.

## Measurement and cost

- **The look's added wait:** only after a committed resize on a Codex terminal, at most 3 s. Claude
  Code's `resizeQuietMs` is 0, so it never waits.
- **The added parser handler:** one test of a CSI parameter list per DECSET, as the erase handlers
  already do. No measurable cost.
- **`stoppedLines`:** runs over the page's own unmatched lines, at most a few, on each record change.
- **Polling:** none added.

## Atomicity and restarts

- Every write stays inside one `'line'` or `'operator'` hold, the first byte in the same synchronous step
  as its reading, as now.
- The stopped-line state is page memory, as the rest of `useSentLines` is. A reload loses it, and the
  line is then left to the existing rules (sent / cannot tell), as a reload leaves any sent line today.
- `lastResizeAt` and `drawnSinceResize` are memory of a live session. A Tower restart makes new ones at
  the attach, whose resize re-assert sets them.
- Nothing is written to `global.db` or any file.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|---|---|---|---|
| A Codex release changes its screen (footer words, placeholder, approval wording, the rule under the box) | Medium | A line or Stop refused, never written wrongly | Readings that do not match refuse (R8.3); the rule-below guard refuses a box it cannot bound; the per-release check covers the box as it covers the record |
| A Codex draft in the region-end shape (an empty first row, then `~/` or `gpt-`) reads clean | Low | A line written into a box holding text | The rule-below guard (Phase 1), tested on a constructed screen |
| The mechanical Claude Code test edits hide a behaviour change | Low | Claude Code regression | No assertion edited; each Claude Code test file's diff is checked to be profile arguments only before each commit, and named in the PR |
| The resize detection misses a frame (a screen that never shows the cursor) | Low | A look waits up to 3 s, then reads as usual | The 3 s cap |
| A `/` command from the page opens a Codex panel or picker | Medium | The next line is refused until the person answers it in the terminal | R3.4's choice; `not-ready` names Codex and offers Open terminal |
| Codex's hooks do not report an early-stopped turn (the spec's assumption) | Medium | R5.4 never fires; the line stays "Sent", as today | The verify run checks it (SC12); R5.4 fails safe |
| The Playwright fake Tower diverges from a real Tower for Codex | Low | A scenario passes that a real Tower fails | The verify phase runs the head with a real Codex on a scratch Tower, on the architect's word (SC12) |

## Documentation Updates

- `codev/resources/arch.md`, the Codex paragraph of the conversation view (line 705). Phase 4 updates
  it to describe:
  - the box on a Codex tab, through the input profile per harness;
  - Codex's paste-always framing and Clear it's Ctrl+E;
  - the rule-below guard and the resize quiet;
  - the `/` rule, and the cards' Open terminal.

  Phase 5 adds the stopped line's return from the record.
- `codev-skeleton/`: no change. Nothing there describes the view's input; a search found only
  `resources/commands/consult.md` naming Codex, for consult's sandbox.
- The review (`codev/reviews/2414-…`) routes any new lesson by tier at review time.
