# Plan: Conversation view for Codex agents: type and send from the page

**Specification**: [codev/specs/2414-conversation-view-for-codex-ag.md](../specs/2414-conversation-view-for-codex-ag.md)

## Executive Summary

The spec's Approach 1: Spec 2141's line path, with what differs between Claude Code and Codex held per
harness. Today that path is Claude Code's alone in two ways. Tower gates it on `isClaudeCodeTerminal`
(`conversation/tower.ts:438`, wired in `tower-websocket.ts:151`). And its box reading hard-codes
`CLAUDE_PROFILE` and Claude Code's screen rules (`input/composer.ts:136-137`). The page shows the box
only where the harness table says `input: true` (`AgentPane.tsx:152`, `ConversationView.tsx:440`).

The plan adds one **input profile** per harness. Each harness definition carries it (Spec 2410's seam,
`harnesses/types.ts`) and the line path reads every fact from it. The facts are: the screen profile;
how working shows; whether a screen can be an ask; which hidden-cursor screens count; the paste rule
and its placeholder; Clear it's leading key; the resize quiet; and whether the box hand-back runs.
Claude Code's profile keeps every rule it has today. Codex's profile holds the measured facts (M1–M5).
Then the harness table turns Codex's `input` on, the page's words name the tab's program, and the page
gives back a line stopped before Codex recorded it (R5.4).

Four phases, each one commit on this branch, in dependency order:

1. Tower reads Codex's box.
2. Tower writes lines, keys and drafts to it.
3. The page shows the box on Codex tabs.
4. The stopped line comes back.

The profile is a required value everywhere: no function defaults to Claude Code's. A caller that
forgets it fails at build time (production code is typechecked) or at once in a test. It never
silently reads Codex as Claude Code. So the Claude Code tests' calls and fake sessions gain Claude
Code's profile: a mechanical edit, with no assertion changed. The spec's SC8 is amended in this
commit to allow exactly that (see "Spec amendment" below).

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "phase_1", "title": "Codex's box, read: the input profile per harness"},
    {"id": "phase_2", "title": "Lines, keys and drafts into Codex's box"},
    {"id": "phase_3", "title": "The box on a Codex tab"},
    {"id": "phase_4", "title": "A line stopped before Codex recorded it comes back"}
  ]
}
```

## Phase Breakdown

### Phase 1: Codex's box, read: the input profile per harness

**Dependencies**: None

#### Objective

A settled reading of Codex's box that is as trustworthy as Claude Code's. The reading covers four
things: empty, text or none; working or not; never an ask; and unsettled through a resize's quiet. It
is proven on the captured Codex sessions cut at every byte, with Claude Code's readings unchanged.

#### Files to Create / Modify

- `packages/types/src/conversation-input.ts`: add Codex's paste placeholder,
  `CODEX_PASTE_PLACEHOLDER = /^\[Pasted Content \d+ chars\]$/u`, its box form for `readableDraft`, and
  `CODEX_PASTE_SHOWN_PAST_CHARS = 1000` (M1: 1,000 characters show as text, 1,001 as the placeholder;
  counted in code points). Claude Code's `PASTE_PLACEHOLDER` and `BOX_PLACEHOLDER` stay as they are.
- `packages/codev/src/agent-farm/servers/conversation/input/profiles.ts` (new): the `InputProfile`
  type, plus `CLAUDE_INPUT` and `CODEX_INPUT`. Fields:
  - `gate` (`CLAUDE_PROFILE` / `CODEX_PROFILE`).
  - `working(lines, markerRow, endRow)`: Claude Code's `workingAround` as it is. Codex's is the footer
    `esc to interrupt` under the box only (R4.3).
  - `askOn(lines)`: Claude Code's `askDialogOn`. Codex's is always false (R4.6).
  - `hiddenCountsOn(lines, reading)`: Claude Code's rule as it is (a recognised screen, an ask, or a
    panel). Codex's counts only its approval dialog: `Would you like to …` above `Press enter to
    confirm or esc to cancel` (R4.1).
  - `pastePlaceholder` and `boxPlaceholder`.
  - `alwaysPasted` (Codex true, R3.2) and `shownAsPlaceholder(text)` (Claude Code: `lineIsPasted`;
    Codex: more than 1,000 code points).
  - `clearLead` (Claude Code `[]`; Codex `['\x05']`, Ctrl+E, R6.2).
  - `clearNeedsLastRow` (Codex true).
  - `resizeQuietMs` (Claude Code 0; Codex 3000, R4.4).
  - `handBack` (Claude Code true; Codex false, R5.5).
  - `name` (the program's name, for refusals and the log).
- `packages/codev/src/agent-farm/servers/conversation/harnesses/types.ts`: `HarnessDefinition` gains
  `readonly input: InputProfile | null`.
- `harnesses/claude.ts` sets `input: CLAUDE_INPUT`; `harnesses/codex/definition.ts` sets `CODEX_INPUT`.
- `input/composer.ts`:
  - `BoxSession` gains `input: InputProfile` and `lastResizeAt` (`Pick<PtySession, …>`).
  - `readBox` takes every rule above from `session.input`. The text reading gains `caretOnLastRow`
    beside `caretAtEnd`, computed in `textFacts`.
  - A new unsettled reason, `'resize'`: the session was resized less than `resizeQuietMs` ago and the
    screen has drawn no frame since.
  - `lookForSettledBox`: when the reading is unsettled for `'resize'`, the look's end moves to the
    quiet's end plus `BOX_LOOK_MS`, at most 3 s more (R4.4).
  - `readableDraft` and `holdsLine` take the profile for their placeholder; `holdsLine` matches a
    paste placeholder only when `line.pasted`, which the caller sets from `shownAsPlaceholder`.
  - The module comment is rewritten for two harnesses.
- `packages/codev/src/terminal/pty-session.ts`: `lastResizeAt`, set by `resize()` on `this.clock()`,
  as `lastInputAt` is set.
- `packages/codev/src/terminal/session-screen.ts`: `drawnSinceResize`. It is set false by `resize()`
  and true when the parser takes `CSI ? 25 h` after it, through the same `registerCsiHandler` hook
  that already counts erases (`session-screen.ts:142`). At the end of each drawing frame Codex shows
  the cursor (M5).
- `input/__tests__/codex-captures/` (new): the nine scrubbed `raw-*.jsonl.gz` from
  `codev/experiments/2414-codex-input-measurements/results/`, copied byte for byte. A README names the
  source and how they were made. Tests read their package's own copy, as the Claude Code captures in
  `live/__tests__/captures/` are read.
- `input/__tests__/codex-replay.ts` (new): loads a capture (`{t, who, o|i, mark}` lines, base64) and
  feeds Codex's output into a `SessionScreen` at its recorded size. It reads with `CODEX_INPUT` the way
  `replay.ts` reads Claude Code's: one character at a time where the cursor is shown, once at the end
  of each hidden stretch. It keeps the marks, so each test names the moment it checks.
- `input/__tests__/codex-box.test.ts` (new): the Phase 1 tests below.
- The Claude Code tests that build a `BoxSession` or call `readBox`, `readBoxBack`, `readableDraft` or
  `holdsLine` (`composer.test.ts`, `box-back.test.ts`, `deliver-line.test.ts`, `draft.test.ts`,
  `image-placeholders.test.ts`, `replay.ts`, `image-box.ts`) gain `input: CLAUDE_INPUT` or the profile
  argument. No assertion changes.

#### Deliverables

- [ ] Codex's box read per R4.1–R4.6, through the profile, with no `isClaudeCode` branch.
- [ ] Resize quiet in `PtySession` and `SessionScreen`; the look waits it out.
- [ ] The captures copied into the package, with a loader.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] SC6: a reading within a resize's quiet is unsettled, the next frame settles it, and a look
      started in the quiet waits for it and then reads.
- [ ] SC3 (the reading's part): no Codex reading of the captured approval dialog is an ask. It reads
      `none`, counted with the cursor hidden.
- [ ] SC8: every existing Claude Code test passes with only the mechanical profile edits.
- [ ] `pnpm build` and the package's tests pass.

#### Test Plan

`codex-box.test.ts`, on the captures, every byte cut where 2141's tests cut. Each check names its
capture and mark:

- Empty at the idle box (`box`), including after `/new` (`slash-2`).
- Text for: typed `hello wor`; two pasted rows (continuation indent off); the 1,000-character paste
  (text) and the 1,001-character paste (`[Pasted Content 1001 chars]`, `readableDraft` null); `[Image
  #1]` for each of the four types (`images`); `/`, `/st` and the `@READ` popup (`edges`, read as text,
  never empty); and the unknown command (`slash-1`: text `/arch-init`, `caretAtEnd` false,
  `caretOnLastRow` true).
- `none`, not an ask, at the approval dialog (`approval`), cursor hidden.
- Working (footer `esc to interrupt`): through each captured turn, with the box empty and with
  `half typ`. Idle after each turn ends, and after `esc again to edit previous message`.
- Unsettled `drawing` inside every hidden stretch but the approval dialog's.
- Unsettled `resize` from the 120→40 resize until Codex's next frame (`edges` `narrow-idle`). A fake
  clock and session check the 3 s cap, and the look's longer end (`lookForSettledBox`).
- No reading anywhere in the captures is an empty box while Codex's box holds text (one pass over
  every cut).

`session-screen` and `pty-session` unit tests: `drawnSinceResize` falls on a resize and rises on the
first cursor show after it. `lastResizeAt` moves only when a resize is committed.

No test launches Codex: the captures are its stand-in (SC9).

### Phase 2: Lines, keys and drafts into Codex's box

**Dependencies**: Phase 1

#### Objective

Tower takes a Codex terminal's lines, keys and drafts from the view through the same line channel. Each
is written only on a settled reading of an empty box (or, for Press Enter, of the box holding the line),
under the per-terminal lock, framed as Codex takes it (R3, R5.1–R5.3, R5.5, R6, R7, R8.1).

#### Files to Create / Modify

- `input/deliver-line.ts`: `frameLine` and `frameDraft` take the profile. With `alwaysPasted`, a line
  is one bracketed paste whatever its length (R3.2). The `@` space (R3.3) and the Issue #2260
  Enter-alone case (`holdsDraft`, R3.1) are unchanged and run for both. `takeBack` uses the profile's
  clear keys.
- `input/clear-box.ts`: `clearKeys(rows, profile)` gives `profile.clearLead`, then Claude Code's keys
  (R6.2). For Claude Code the keys are as they are.
- `input/keys.ts`:
  - `decideKey`, Clear it: with `clearNeedsLastRow` and the caret not on the box's last row, it refuses
    `box-holds-text`. The page then shows its existing "holds text" notice with Open terminal.
  - Stop's decision is unchanged in code: a Codex reading is never an ask, so the approval dialog
    refuses `no-box` (R5.3).
  - `pressKey`: `holdsLine` gets the profile.
  - `watchHandBack` is not called when `profile.handBack` is false (R5.5); the line channel decides
    that.
- `input/draft.ts`: `decideTake`'s clear keys and `readableDraft` come from the profile.
  `decideTake` refuses `not-cleared` when `clearNeedsLastRow` and the caret is off the last row (the
  Claude Code test of `caretAtEnd` stays). `putDraft` frames by the profile (one paste for Codex).
- `input/line-channel.ts`:
  - `LineChannelDeps.isClaudeCode()` becomes `input(): InputProfile | null`: the terminal's harness's
    profile, null when its agent takes no input. A throw still counts as no.
  - Refusals name the terminal's program, or say no agent of a harness that takes input.
  - `input-ready` says `images: true` and `drafts: true` whenever the profile is not null (R8.1).
  - `lastLine.pasted` comes from `profile.shownAsPlaceholder(text)`.
  - The Stop watch (`watchHandBack`) runs only with `profile.handBack`.
  - The module comment covers two harnesses.
- `conversation/tower.ts`: `isClaudeCodeTerminal` becomes `inputProfileOfTerminal(terminalId,
  scope)`. It finds the agent as now, takes `towerHarnesses().forAgent(agent)` (so a Codex Machine
  Manager, a kind Codex's definition does not serve, gets null: R1.2), and returns its `input` only
  when `conversationHarness(agent.harness)?.capabilities.input` is true. The interrupt watch is
  already off for Codex (`tower.ts:215`): unchanged.
- `tower-websocket.ts:149-151`: passes `input: () => inputProfileOfTerminal(session.id, scope)`.
- Tests:
  - `input/__tests__/codex-line.test.ts` (new): the Phase 2 tests below.
  - `line-channel.test.ts` and `tower-websocket-line.test.ts`: `isClaudeCode` becomes `input`. Their
    "not Claude Code" cases become "no input profile", with a Codex case added. These are the tests the
    spec names as changing.
  - `deliver-line.test.ts`, `keys.test.ts`, `draft.test.ts`, `clean-line.test.ts`,
    `stop-cancels.test.ts`, `open-panel.test.ts`: the profile argument (mechanical).

#### Deliverables

- [ ] Lines, Stop, Press Enter, Clear it, take and put for Codex, by the profile.
- [ ] The line channel and Tower gate on the harness's input profile; `input-ready` follows it.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] SC2: on the captured screens, a Codex line is one bracketed paste and Enter 80 ms later. It is
      written only after a settled empty reading, inside a `'line'` hold. It is refused with nothing
      written for other text (`composer-busy`) or no box (`not-ready`). When the box holds exactly the
      line, only Enter is written. A hidden-cursor frame is retried, not refused.
- [ ] SC3: Stop writes Esc only on a reading with `esc to interrupt`. It refuses on the idle box, after
      `esc again to edit previous message`, and on the approval dialog.
- [ ] SC5: Press Enter, Clear it, take, put and images on the captured screens behave as R3, R6 and R7
      say. Clear it empties the unknown command's box (Ctrl+E first) and refuses a caret above the last
      row.
- [ ] A Codex Machine Manager's terminal and a shell get no profile (R1.2).
- [ ] SC8: Claude Code's frames, keys and answers are byte-identical to before (the existing tests, with
      only the mechanical profile edits).

#### Test Plan

`codex-line.test.ts` drives `deliverLine`, `pressKey`, `takeDraft` and `putDraft` against a fake
session. The fake's `SessionScreen` is fed captured Codex output up to a chosen mark, with a fake clock,
and records every write. It checks:

- The idle box: one bracketed paste, then `\r` 80 ms after the last piece, inside a `'line'` hold
  (`holdSessionToRead` spied, as `deliver-line.test.ts` does). A line of 5,000 bytes is still one paste.
- `look at @READ` gains the space.
- The box holding `hello wor` refuses `composer-busy`; the approval dialog refuses `not-ready`; the box
  holding exactly the line gets `\r` alone.
- A line with an image pastes its path, waits for `[Image #1]` (`images`), then the text and Enter.
- Stop on the working box writes `\x1b`; on the idle box it refuses `not-working`; on the approval
  dialog, `no-box`. No hand-back watch runs (the `watch` dependency is never called).
- Press Enter on `[Pasted Content 1659 chars]` with a 1,659-character last line writes `\r`. On another
  text it refuses `not-the-line`.
- Clear it on `slash-1`'s box writes `\x05` then `\x15`. On three pasted rows it writes `\x05 \x15
  \x7f\x15 \x7f\x15`. With the caret moved up (a fake screen) it refuses.
- Take reads `hello wor` whole and empties it with Ctrl+E first. It refuses the placeholder box as
  unreadable. Put of a short draft is one paste with no Enter.

`line-channel.test.ts` gains:

- `input-ready` `{ drafts: true, images: true }` for a Codex profile, and `{}` for none.
- A Codex line reaches `deliver` with the Codex profile.
- The refusal names the program.

`tower-websocket-line.test.ts` uses the real `inputProfileOfTerminal` over stubbed agents. It checks
Claude Code → Claude Code's profile, Codex builder → Codex's, Codex Machine Manager → null, and a
shell → null.

### Phase 3: The box on a Codex tab

**Dependencies**: Phase 2

#### Objective

The page shows a Codex tab the same box a Claude Code tab has, with every word naming the tab's program
(R1, R2, R3.7, R7.2).

#### Files to Create / Modify

- `packages/types/src/harnesses.ts`: Codex's row becomes `input: true`, and its comment is updated.
- `apps/web/src/conversation/program.ts`: `ProgramWords` gains three things.
  - `pastedNote: string | null`: Claude Code's "Reaches Claude Code as pasted text"; Codex's null,
    since Codex records the text itself (R2.2).
  - `staysAsPlaceholder(text)`: Claude Code's `lineIsPasted`; Codex's more than
    `CODEX_PASTE_SHOWN_PAST_CHARS` code points (R7.2).
  - `matchesAsPaste(text)`: Claude Code's `lineIsPasted`; Codex's false (R3.7).
- `apps/web/src/conversation/input/drafts.ts`, `notices.ts`, `pending.ts`, `attachments.ts`: every
  constant naming Claude Code becomes a function of the program's name with the same Claude Code text
  (SC8). Their callers pass `program.harness.name`.
  - `drafts.ts`: `UNREADABLE_TEXT`, `STILL_THERE_TEXT`, `PUT_TEXT`, `TO_HISTORY_TEXT`, the differs
    text, `PASTED_STAYS`, and the put and take effects' texts.
  - `notices.ts`: the cause table, the key refusals, `handBackNotice` and `DROPPED_WITH_IMAGES`.
  - `pending.ts`: `NOT_TAKEN_WORD` and `CANNOT_TELL_WORD`.
  - `attachments.ts`: the type refusal.
- `apps/web/src/conversation/input/InputBox.tsx`: takes the tab's `ProgramWords` (from
  `ProgramContext`, which `ConversationView` already provides). It uses them for the notices above,
  for the pasted note (`pastedNote`, shown only when not null) and for the draft put's placeholder rule
  (`staysAsPlaceholder`). No new control and no new style (R2.2, R2.3).
- `apps/web/src/conversation/ConversationView.tsx`:
  - `noteSent` sets `pasted` from `program.matchesAsPaste`.
  - `TerminalTyping` and `terminalTypingText` go (R2.1). With Codex's input on, no harness in the
    table lacks input, and a harness not in the table gets its terminal as before.
  - Sending and stopping never change the selected tab. That holds as it does for Claude Code (R2.4);
    SC11's test proves it.
- `apps/web/src/components/AgentPane.tsx`: no change. `input` now reads true for Codex, so the link is
  lent (`AgentPane.tsx:152`, `:197`).
- Tests:
  - `apps/web/__tests__/conversation/codex-tab.test.tsx`: the no-box test becomes "the box, Send,
    Stop while working, attach; no line in its place". Codex's words are checked in each notice the box
    can show.
  - `apps/web/__tests__/conversation/input/*.test.ts(x)`: the constants become calls with
    `'Claude Code'` (mechanical, the same texts).
  - `apps/web/playwright/conversation/codex.scenarios.ts`: SC-PAGE-1 now expects the box and
    `line-hello`/`ping` on the terminal's connection. A new scenario covers a line, Stop, a refused
    line and the tab staying selected, at phone and desktop sizes.
  - `packages/codev/src/agent-farm/__tests__/e2e/spec-2136-conversation.test.ts:191`: expects the box
    on the Codex tab in place of the typing line.

#### Deliverables

- [ ] Codex's `input: true`; the box on Codex tabs; the words name the program.
- [ ] The pasted note, the draft-put rule and sent-line matching by the harness.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] SC1: a Codex tab shows the same box in the same place, and no "Codex takes typing in its
      terminal.". Screenshots at 390 px, then 1280 px, are saved in the review folder at the gate.
- [ ] SC7: every notice and word on a Codex tab's box names Codex; none names Claude Code.
- [ ] SC11: sending, stopping and a notice's buttons leave the selected tab unchanged.
- [ ] SC8: every Claude Code page test passes with only the constant-to-call edit.
- [ ] `pnpm build`, the web unit tests and the Playwright conversation scenarios pass locally.

#### Test Plan

Unit (vitest, jsdom), in `codex-tab.test.tsx`:

- The box is present; Send is enabled once there is text; Stop shows while the served state is
  working and is off while it is needs-input.
- Each refusal's notice (`composer-busy`, `not-ready`, `image-not-attached`) says "Codex".
- A 1,200-character draft stays in the page on a flip, with Codex's words. A 900-character draft is
  put.
- The pasted note is never shown on a Codex tab.

Words: one test lists every Claude-named function and checks its Codex text contains "Codex" and not
"Claude".

Playwright (the fake Tower of `fake-pty-socket.ts`, which answers `line-hello` for any tab), in
`codex.scenarios.ts`:

- The box on the flipped Codex tab, at phone and desktop sizes.
- A line written, reaching the PTY.
- A scripted `composer-busy` with its notice.
- Stop's key frame.
- The selected tab unchanged after each.

### Phase 4: A line stopped before Codex recorded it comes back

**Dependencies**: Phase 3

#### Objective

A line the page sent, stopped before Codex recorded it, comes back into that page's box with its images
under R5.4's six conditions, and in no other case. A Stop from the terminal counts the same.

#### Files to Create / Modify

- `apps/web/src/conversation/input/pending.ts`: `stoppedLines(lines, seen, entries, facts)`, pure.
  It returns the keys of the lines that come back. A line comes back when all of these hold:
  1. It is written whole (`progress === 'written'`) and does not start with `/`.
  2. It was sent while the served state was not working.
  3. It is the only unmatched line (`seen: 'no'`) of this page on its anchor.
  4. A turn start was seen since it was sent (kept per line, below), and the agent is not working
     now.
  5. After its anchor, the first record entry that is a prompt, a reply or an interrupt marker is an
     interrupt (`system`, `interrupted`). Its timestamp must be at or after that turn start.
  6. It has not come back before.

  Each condition is one named check, so a test can break exactly one.
- `apps/web/src/conversation/ConversationView.tsx` (`useSentLines`):
  - Each `Sent` keeps `workingAtSend` and `turnSeen`: the first served `turnStart` that is not null
    and differs from the one at send. The served value goes null once the agent is idle
    (`agent-state/store.ts:150`), so it is kept, not read later.
  - Each render runs `stoppedLines` for a harness without the hand-back (`program.harness.id ===
    'codex'`, by `programWords`' row: no harness test elsewhere) and hands the result to the box.
  - A line that came back is marked so it never comes back twice.
- `apps/web/src/conversation/input/InputBox.tsx`: `stoppedBack(line)` puts the text into an empty box,
  or into the typing history when the box holds other text. Its images come from the page's copies
  (`bringBack`), and `channel.dismiss(key)`. It shows a notice through `returnedNotice` with a
  `stopped` cause, as for a cancelled line: "Stopped before Codex took it." plus where the text went.
  This is the notice a returned line already gets; no new control.
- `apps/web/src/conversation/input/notices.ts`: the `stopped` cause, named by the program.
- `apps/web/__tests__/conversation/fixtures/codex-early.ts` (new): the `early` session's record
  timeline from `results/records.json` (prompt-less `task_started` then `turn_aborted`), as entries
  the allowlist would give.
- `apps/web/__tests__/conversation/input/stopped.test.ts` (new): the Phase 4 tests below.

#### Deliverables

- [ ] `stoppedLines` with R5.4's six conditions.
- [ ] Per-line facts kept in `useSentLines`; the line back in the box with its images and the notice.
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
      - the page that did not send it.

      A terminal Stop (the same record, no page Stop) gives the line back too.
- [ ] A line that came back and whose prompt then shows is drawn as the record's prompt; the box's text
      is left to the person.
- [ ] Every existing `pending.ts` test passes (SC8).

#### Test Plan

`stopped.test.ts`, pure, on the captured `early` timeline and timelines built from it:

- One test per condition, each breaking exactly that one condition and expecting no return.
- The positive case returns the key once. A second run returns nothing (condition 6).
- The terminal-Stop case is the same record with no key press.

A component test (`codex-tab.test.tsx`) feeds the served state (idle → working with a new `turnStart`
→ idle) and the early timeline. It checks the text, then an image, back in the box, the notice saying
Codex, and the line gone from the list.

## Spec amendment (made in this commit)

SC8 said the Claude Code tests change "only where a word constant becomes a function of the program's
name". The profile is required, never defaulted, so the Claude Code tests' calls and fake sessions also
gain Claude Code's profile. SC8 now also allows that, with no assertion about Claude Code changed. The
behavioural promise is unchanged: what Claude Code tabs do, write and say stays as before.

## Build, packaging and CI

- No new dependency. The captures are package test fixtures (about 90 KB gzipped), not shipped:
  `packages/codev` publishes `dist` and `skeleton`, never `src/**/__tests__`.
- `packages/types` builds first (as now); `apps/web` and `packages/codev` read the new exports through
  the workspace.
- The dashboard bundle (`packages/codev/dashboard-dist`, untracked) is rebuilt by `pnpm build` as
  now.
- CI runs the vitest suites. The dashboard browser suite (`dashboard-e2e.yml`) is dispatched once on
  the gate head (SC10), and its run is named in the PR.
- No platform code changes (no process spawning, shells, paths or Tower lifecycle). The resize time is
  a field on the existing session object, so the on-demand Windows workflow is not needed.

## Measurement and cost

- The look's added wait only happens after a resize, at most 3 s, on Codex terminals. Claude Code's
  `resizeQuietMs` is 0, so it never waits.
- The page's `stoppedLines` runs over the page's own unmatched lines, at most a few, on each record
  change: no measurable cost.
- No polling is added.

## Atomicity and restarts

- Every write stays inside one `'line'` or `'operator'` hold, the first byte in the same synchronous
  step as its reading, as now.
- The stopped-line state is page memory, like the rest of `useSentLines`. A reload loses it, and the
  line is then left to the existing rules (sent / cannot tell), as a reload leaves any sent line today.
- Nothing is written to `global.db` or any file.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|---|---|---|---|
| A Codex release changes its screen (footer words, placeholder, approval wording) | Medium | A line refused or Stop refused, never written wrongly | Readings that do not match refuse (R8.3); the per-release check covers the box as it covers the record |
| The mechanical Claude Code test edits hide a behaviour change | Low | Claude Code regression | No assertion edited; the diff of each Claude Code test file is checked to be profile arguments only before commit, and named in the PR |
| The resize detection misses a frame (a screen that never shows the cursor) | Low | A look waits up to 3 s, then reads as usual | The 3 s cap |
| Codex's hooks do not report an early-stopped turn (the spec's assumption) | Medium | R5.4 never fires; the line stays "Sent" as today | The verify run checks it (SC12); R5.4 fails safe |
| Playwright fake Tower diverges from real Tower for Codex | Low | A scenario passes that real Tower fails | The verify phase runs the head with a real Codex on a scratch Tower, on the architect's word (SC12) |

## Documentation Updates

- `codev/resources/arch.md`, the Codex paragraph of the conversation view (line 705): the box on a
  Codex tab, the input profile per harness, Codex's paste-always framing, Clear it's Ctrl+E, the resize
  quiet, and the stopped line's return from the record. Updated in Phase 3, with the return added in
  Phase 4.
- No `codev-skeleton/` change: nothing there describes the view's input (searched: only
  `resources/commands/consult.md` names Codex, for consult's sandbox).
- The review (`codev/reviews/2414-…`) routes any new lesson by tier at review time.
