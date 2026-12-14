# Review: Conversation view, step 2: type and answer from the page

## Summary

This project builds the first half of step 2 of Spec 2136. A Claude Code tab turned to Conversation now
has a box at its foot. A line typed there goes into Claude Code's own input box, as the person's typing,
while the agent is idle or while it works. Send and Stop are two buttons in fixed places. Stop presses Esc
only when the screen shows Claude Code working. When Claude Code hands an interrupted prompt back, the page
says so and offers Clear it. A line Claude Code has not taken after 3 s offers Press Enter. History and the
draft are kept on the device, with the never-kept rules. The served state now leaves `working` within a
second of an interrupt (#2128). Everything runs through Codev Cloud's path prefix.

The work was nine plan phases on one branch. Answering asks on their cards (Spec 2136's R9, SC2.10–SC2.13)
is the second pull request, in issue #2230, by the owner's decision on the plan (main-235).

Two of the three parts the spec marks "evidence" rest partly on stand-ins. Below, "Real Claude Code runs"
says which in plain words.

## Spec Compliance

Spec 2136's step-2 criteria, then this step's own (SC2.17–SC2.29). "Real Claude Code" means the release
contract check on a scratch Tower; the stand-in is the `claude` program the real-Tower suite runs.

- [x] SC2.1: every key rule of R8.2, IME composition included (phase 5).
- [x] SC2.2: history and draft, caps, expiry, never-kept rules, both clear actions, storage failing, in a
      real browser's storage (phase 8). Chromium here; Firefox and WebKit in CI.
- [x] SC2.3: a line and a delivery never interleave (both orders); `busy` after 2 s; an operator's ceiling;
      framing; one pending line; `composer-busy` and `not-ready` on captured screens (phases 2, 3).
- [x] SC2.4: a marker sent in three lines (short at idle, a tab line as a paste, a long one typed) is in
      neither Tower's log nor `global.db` and its journal (phase 9, real Tower).
- [x] SC2.5: a reset drop with reconnects refused 4 s; typing kept; the draft survives a reload; nothing
      reaches the terminal until a fresh Enter (phase 9, real Tower). The "older Tower" half runs on the stub
      only (below).
- [x] SC2.6: key to paint, headless Chromium, real key events, 220 keys each: median 5.1 ms, p95 8.8 ms at
      0 ms of added one-way delay; median 5.4 ms, p95 8.6 ms at 300 ms. The bounds are 34 ms and 50 ms.
- [ ] SC2.7 (evidence): on real Claude Code, a line sent mid-turn was queued and then taken (Tower's half,
      both runs). The page's half (Sent, then Queued, then the prompt) is tested on the stub and on the
      stand-in, but not on real Claude Code: neither run reached the page part.
- [x] SC2.16: "Sent" within 1 s of `written`, at 0 and 300 ms of delay, through the prefix (phases 5, 9).
- [ ] SC2.8 (evidence): on real Claude Code, both runs passed Stop during text, Stop before output with the
      hand-back, `composer-busy` while the box holds it, Clear it, then Press Enter. The page's half through
      a browser rests on the stand-in.
- [x] SC2.9: after an interrupt with output and without, the served state went idle 756 ms and 755 ms after
      the Stop on real Claude Code (run 2), within the 2 s.
- [ ] SC2.10–SC2.13: not in this pull request. They are issue #2230 (owner's decision, main-235).
- [x] SC2.14: the menu guard and the `/` and `@` hint (phase 8).
- [x] SC2.15: every step-2 browser test runs through the prefix stand-in on a real Tower, except six that
      run on the stub only, each named with its reason (below). The contract check has the step-2 items;
      on real Claude Code it ran through Press Enter (below).
- [x] SC2.17: a desktop window holds the size while a phone sends, stops and clears: size, resize count and
      holder unchanged (phase 9, real Tower; a socket test besides).
- [x] SC2.18: 390×844 with touch and the on-screen keyboard: box, Send, Stop and the newest item in view,
      nothing sideways, buttons at least 44 px (phase 5).
- [x] SC2.19: over the captures read after every byte, settled only on whole frames, no line refused for a
      half-drawn screen, none written over text (phases 2, 3). Trusting half-drawn frames fails 17 tests.
- [x] SC2.20: C2–C4 on the account dialog, the first-run screens, an idle Claude Code the state still calls
      working, two Stops in 4 s, Press Enter, Clear it (phase 6).
- [x] SC2.21: Send on a connection given up reconnects, sends nothing, keeps the text; also after the page
      was hidden (phases 4, 5).
- [x] SC2.22: Esc, Ctrl+C and a tab never act as keys; the page counts what it removed; a control-only line
      is not sent and Tower rejects it (phases 3, 9).
- [x] SC2.23: a drop between a line and its result keeps the text, says it may not have been sent, sends
      nothing again (phases 4, 5).
- [x] SC2.24: detail 4's matching over recorded entries (phases 5, 6, 9).
- [x] SC2.25: a `line` or `key` to a shell, a codex agent or an unknown agent is `rejected`, nothing written
      (phases 3, 9).
- [x] SC2.26: answer bounds on a controlled clock (phases 2, 3, 6).
- [x] SC2.27 (evidence): on real Claude Code, run 1: a short line; six lines (998 bytes, recorded as typed);
      a line ending `@slow.sh` (whole); a 5,370-byte line (inside `<pasted_content>`, as detail 11 says).
      Run 2 passed them again.
- [x] SC2.28: positions and sizes of the box, Send and Stop the same idle, working and stopping, at both
      widths (phases 5, 6).
- [x] SC2.29: a sent line keeps its place, width and background from Sending to the record's prompt; no
      new header or terminal-tab control (phases 5, 8).

### Real Claude Code runs (the architect's word for each)

Claude Code 2.1.346, Haiku by the command line, a scratch Tower with its own run folder.

- **Run 1** stopped at 280 s: 44 pass, 1 fail, 2 info. Every step-1 item passed, and 13 of step 2's 14.
  The failure was the check's own input: the placeholder item pasted about 950 characters, which Claude
  Code draws as text. It stopped at `/config`: the check read the echo row `❯ /config` as the box still
  holding the command, saw no menu, sent no key, and timed out.
- **Run 2** stopped at 125 s on my own guard: 44 pass, 0 fail, 2 info. All of step 1 and every input item
  through Press Enter passed. The rebuilt placeholder paste came to 4,662 bytes, under the 4,700 the guard
  required. The guard threw before the paste was sent.
- **Run 3**, after the stand-in pass, stopped at 289 s in the page evidence: 45 pass, 1 fail, 2 info. New on
  real Claude Code: the slash command with arguments (its echo whole, the compaction run), step 1's evidence
  timings, SC2.7's Sent → Queued → prompt, and SC2.9 after output (900 ms). Its fail and its stop each
  found a fault:
  - the check's own: 2.1.346 draws the box's sign with a no-break space and keeps that cell when text
    appears, so the placeholder's row is the sign, a no-break space and `[Pasted text #3 +78 lines]`. An
    echo of a past prompt has a plain space. `boxRow` matched only a plain space and read an echo. Claude
    Code's behaviour passed: placeholder drawn, Press Enter refused `not-the-line`, Clear it emptied the box.
  - Tower's line channel: a Stop's 4 s watch for its hand-back was still running when the next Stop's
    hand-back came, and answered it late as "the box holds text". The page's notice turned from "holds
    your stopped line" to "holds text" 23 ms later. A person pressing Stop twice within 4 s would see the
    same. Fixed in the review phase (Adjacent fixes).
  - About 3 cents (33 Haiku replies). No new folder-trust entry; two new session records.
- **Run 4**, after both fixes, stopped at 184 s at the menus: 46 pass, 0 fail, 2 info. Everything before the
  menus passed on real Claude Code, among it the paste's placeholder (the check's fix), and on the page
  SC2.8 and SC2.9 before output: the hand-back notice, the line still in Claude Code's box after 3 s, a line
  onto it refused `composer-busy`, Clear it. Tower's log shows no late answer from an earlier Stop. `/config`
  opened and its footer identified it; one Esc, sent by the same path as the Esc that interrupted text
  earlier in the run, drew nothing in 8 s and left the panel open. The check sent no further key. About 3
  cents (33 Haiku replies). No new folder-trust entry; two new session records.
- **Run 5**, the last for this pull request, with `/config` last among the menus, stopped at 203 s on
  `/config`: 46 pass, 0 fail, 2 info. Everything before the menus passed again, the page's SC2.8 and
  SC2.9 included. The menus:
  - `/resume`, `/permissions`, `/mcp` and `/hooks` each opened a menu, identified by its footer, and one Esc
    closed it;
  - `/agents` opened no menu: 2.1.346 prints "The /agents wizard has been removed." and gives the box back;
  - `/config` opened and was identified, and one Esc drew nothing in 8 s, as in run 4. The check sent no
    further key.
  - About 3 cents (33 Haiku replies). No new folder-trust entry; two new session records.
- On the Mac, all five runs: no limit, account, sign-in, update or credit screen; no folder-trust question
  (the scratch path was already trusted from step 1). The model key was `fable` before and after;
  `~/.claude/settings.json` had the same checksum; no top-level key of `~/.claude.json` was added or
  removed. Its changed values are caches and counters, which the Mac's other sessions also changed in the
  25 minutes before. Runs 1 and 2 cost about 2 cents and 2.6 cents (26 and 27 Haiku replies).
- 2.1.346 is **not** in the versions file: no run passed in full (each of the last two stopped at `/config`).

**Not verified on real Claude Code** (the architect ruled run 5 the last real run for this pull request):

1. **Esc closing `/config`.** Runs 4 and 5 both identified its panel by its footer ("esc to close"); one Esc,
   by the same path as the Esc that interrupted text earlier in each run, drew nothing in 8 s and left the
   panel open. Why is not known: 2.1.346's native build ships its logic as compiled bytecode, and only its
   strings are readable. The check never sends a second key into a panel.
2. **`/agents` as a menu.** On 2.1.346 it is not one. It stays on `CLAUDE_MENU_COMMANDS` (the architect,
   2026-12-12): older versions still open a menu for it, and refusing a bare `/agents` writes nothing.

**Corrected on 2026-12-14 (Issue #2290).** Two statements here are wrong. The Esc did draw: 2.1.346's
`/config` opens in its search field (footer "esc to go back"), the first Esc moves to the list (footer "esc
to close"), and a second one closes it; the terminal log of a later run holds that change about 0.1 s after
the Esc. And the next paragraph's "With a menu open in the terminal, Tower reads no input box" was not true
of a panel whose command is echoed above it: the view read the echo row as a box holding `/config`, so Clear
it would have written Ctrl+U into the panel, and Press Enter an Enter when that command was the last line
sent from the view. #2290 fixes the reading.

Every other item of the check has run on real Claude Code and passed (runs 4 and 5), and the other four
menus opened and closed as the check expects.

Nothing a person does through the page depends on that Esc. The page refuses a bare menu command before
anything is written (the text stays, "This opens a menu in the terminal.", Open terminal). With a menu open
in the terminal, Tower reads no input box and writes nothing from the page: a line, Press Enter and Clear
it are refused `no-box`, and Stop writes Esc only over a working screen or an ask's dialog. The check's Esc
only tidies up between menus; what the item verifies is that each bare command opens a screen that is not
the box.

The stand-in shows a placeholder for pastes over 800 characters, but run 1 saw real Claude Code draw a
950-character paste as text, and runs 3 to 5 drew the check's 5,757-byte paste as a placeholder. So the real
limit is between the two and not measured. Tower pastes only a line with a tab or over 4,700 bytes, so its
own rule does not depend on that limit.

### Stub-only scenarios (SC2.15)

Six input scenarios run on the stub Tower only. Each is named in `spec-2141-input.test.ts` with its reason,
and a test checks that each name exists once:

- every refusal in turn (`not-writable`, `dropped`, `interrupted`, `rejected` come from no screen; the ones a
  screen gives have real-Tower tests);
- the box against a Tower without support (this Tower takes lines);
- the axe check (its notice is a scripted `composer-busy`; the refusal itself has a real-Tower test);
- the served state still working 4 s after a Stop (on a real Tower the interrupt watch ends it within a
  second);
- four Stop refusals on one screen, and Press Enter refused then written on one screen (each has a
  real-Tower test from its own screen).

## Deviations from Plan

### Phase 1: measurements

- The scripts needed more turns than named (about 24): 20 and 10, plus 5 before the hold. There were two
  faults of mine. 2.1.345 writes the question dialog's footer in lower case. Script 1 did not recognise
  it and sent 12 presses of Ctrl+U and Backspace into the dialog (scratch session, nothing chosen). Now an
  unknown footer stops the script with no key. Script 2's scrubber missed a usage notice drawn word by
  word; it now matches pieces in order.
- Detail 11 came out on its second branch. A long line is **typed** in 100-byte pieces. A line with a tab,
  or over 4,700 bytes (the spec said "about 5,000"; amended to the number), stays a bracketed paste, with a
  note in the box.

### Phase 2: holder_and_reading

- `readBox` takes no `agent` argument: only Claude Code terminals take lines (detail 6).
- `lookForSettledBox` acts in the same synchronous step as the settled reading, instead of returning the
  reading for the caller to act on after an `await`.
- Detail 8 amended (my decision): Claude Code draws every dialog with the cursor hidden and leaves it
  hidden. A hidden-cursor reading therefore counts when it shows one of those screens. It can only refuse.

### Phase 3: line_delivery

- The agent is identified by terminal id alone (`agentOfTerminal`): the connection can come by
  `/ws/terminal/:id`, which names no workspace.

### Phase 4: page_channel

- The channel, not the `Terminal`, says `line-hello` and `ping`: the channel is in the lazy chunk and could
  miss answers sent before it loaded.
- The link is lent only while the view is mounted: step 1's "off means today" test requires a tab never
  turned to Conversation to get a bare terminal's props.
- My decisions: a line not `written` takes back the lines waiting behind it; a result is awaited at most
  10 s, then `unknown` and the connection is taken as stale.

### Phase 5: box_on_the_phone

- R8.1 focus: the box never takes focus from a control in its own tab (issue #2226's scenario caught the
  first version).

### Phase 6: stop

- Send and Stop are compact icon buttons, at the architect's request after phase 5 (36 px on a desktop,
  44 px on touch). "Stopping…" is Stop's busy state.
- Stop with text in Claude Code's box is refused (`box-holds-text`). With text in its box, Claude Code
  draws no working sign, so the screen cannot tell working from idle, and C3 allows Esc only on a working
  screen. This adds one refusal to detail 5.
- "Not taken yet" is on the line's own item (R8.11), not in the notice.

### Phase 7: interrupted_state

- The tracker, on the record's interrupt marker, arms the screen watch instead of calling the store. With a
  line queued, Claude Code records the interrupt and runs the queued line at once, so the record alone would
  serve idle while it works.
- The signs, as #2128 asks: after output began, Claude Code's `∷ Interrupted · What should Claude do
  instead?` row under the turn's prompt; before any output, the turn's prompt handed back into the box.
- Known limits: an Esc Tower never saw (`afx attach`) with no page streaming the agent keeps today's
  behaviour. So do a prompt not yet parsed when the watch is armed, and a person editing the handed-back
  prompt within the watch.

### Phase 8: history_and_guards

- The `/` and `@` hint is drawn above the box's row, not under it (R10.1 says under). Under it, the box
  would move up as the first character is typed.

### Phase 9: real_tower_and_contract

- The stand-in is `.ts` run by tsx, not `.mjs`, so it draws with step 1's `ClaudeScreen`. It writes no
  record and posts no reports: the driver does both, as step 1's drivers do.
- `ClaudeScreen` changes, step 1's suite included: the box draws its text; the idle mode line says
  "? for shortcuts"; with text in the box there is no status line, mid-turn too (measured in phase 1).

### Adjacent fixes (named for the PR)

- `ScrollKeeper.tsx`: a reader at the bottom stays at the bottom on any update and when the scroller's own
  height changes. Before, the keyboard's padding or a growing box left the newest item under the box.
- `Terminal.tsx`: Refresh while a socket was still opening made a second live socket beside it. Refresh
  and the link now share `connectAfresh()`.
- `store.ts`: the interrupt rule covers `needs-input` too. Spec 1595 measured that an ask declined with Esc
  ends the turn with no hook, so `afx interrupt` on an ask left the agent `needs-input` until its next
  prompt.
- Step 1's tests:
  - three locators of the "Reply complete" announcer also matched the box's "Stopping…" region;
  - the keyboard-reach check counted disabled controls;
  - the R2.6 test's driver had the wrong type, which Playwright does not check;
  - the focus scenario hides the view with the other Claude Code tab, which shares its pane in both
    drivers.
- The real-Tower driver (found by CI, fixed in the review phase): the driver clicks the right pane's tabs
  to mount them. On a fast machine the view had not yet focused its box when it clicked; on CI's Linux
  runner it had, and the click took the focus away. R8.1 then failed on the desktop size only, every retry.
  The first fix put the focus back where the page had put it after the driver's clicks. Forcing the CI
  order locally reproduced the failure, and that fix passed it, but CI's next run failed the same way:
  the give-back raced the view taking the focus while the clicks ran. The driver now mounts tabs with a
  dispatched click event, which runs the tab's handler and moves no focus, so its own mounting cannot
  touch what R8.1 reads.
- Tower's line channel, found by real run 3: a Stop's watch for its hand-back outlived a later Stop. Each
  terminal now counts turns at its box: a Stop written, or a line's delivery begun, from any connection. A
  Stop's watch holds only while its own turn is the last, and a watch that a later turn superseded is never
  answered. Three unit tests failed before the fix. A real-Tower page test records every notice from the
  second Stop until the first Stop's watch is over, and Tower's answers by key; before the fix the page
  showed "holds text" where it should say the stopped line is back.
- The contract check, found by real run 3: `boxRow` takes the box's sign followed by any white space (2.1.346
  puts a no-break space there), and the placeholder item waits for Tower's own reading of text in the box.
  The stand-ins now draw the box's sign as 2.1.346 does; with that, the stand-in pass failed as the real run
  did, before the check's fix.
- `hot-tier.test.ts` (from main, #2238): it split `lessons-critical.md` on `'\n'`, so on a Windows CRLF
  checkout it never found the rule line and failed on every Windows run, other branches' too. One line:
  `split(/\r?\n/)`, by the architect's word kept identical to the same fix on aspir-2225.

## Consultation Feedback

Two reviewers are configured for this repository's porch (`.codev/config.json`: codex and claude). No
Gemini lane ran.

### Specify Phase (Round 1)

#### Codex: REQUEST_CHANGES
- **Concern**: R9 unspecified pending the measurement → **Addressed**: detail 10 decides part two for every
  outcome.
- **Concern**: open questions let the plan change R8.6 after approval → **Addressed**: detail 11 states the
  framing for each outcome.
- **Concern**: Press Enter could send another person's draft → **Addressed**: C4 requires the box to hold
  that line.
- **Concern**: a line emptied by sanitising could send a bare Enter → **Addressed**: detail 3, SC2.22.
- **Concern**: "Sent within a second" contradicts the waits → **Addressed**: the Desired State says
  Sending… at once and Sent after `written`.

#### Claude: REQUEST_CHANGES
- **Concern**: R9 undecided → **Addressed** (detail 10).
- **Concern**: details 4, 6, 7 have no criterion → **Addressed**: SC2.24–SC2.26.
- **Concern**: a paste placeholder leaves long lines "not taken" → **Addressed** in part: detail 4 matches
  a placeholder, and C4 makes Press Enter safe.
- **Concern**: C1 reinvents #1664's composer settle → **Rebutted** in part: "settled" is defined by state;
  `noteComposer` is time-based and cannot be tested byte by byte.
- **Concern**: C1 lengthens the lock hold → **Addressed**: detail 7 states the bound, SC2.26.
- **Concern**: C3 misses an idle Claude Code the state calls working → **Addressed**: Esc only on a working
  screen.
- **Concern**: C1–C5 would ship unruled → **N/A**: the owner ruled on them with the plan.
- **Concern**: the suggested cut of detail 4 and R8.11 → **Rebutted**: R8.11 is approved text.

### Plan Phase (Round 1)

#### Codex: REQUEST_CHANGES
- **Concern**: R9 only outlined → **Addressed**: the plan says how it is planned under each of the owner's
  choices (he chose two pull requests).
- **Concern**: safety checks must be redone inside the lock → **Addressed**: lines and keys decide on a
  reading in the same synchronous step as the write; race tests.
- **Concern**: the channel in the lazy chunk, built by the eager `AgentPane` → **Addressed**: a small
  `TerminalLink` in the main chunk.
- **Concern**: a late report can set an interrupted turn working again → **Addressed**:
  `store.interrupted()` closes the turn.
- **Concern**: exactly one result, async failures → **Addressed**: `try`/`catch`/`finally`, tests.

#### Claude: REQUEST_CHANGES
- Eleven points, all **Addressed**, among them:
  - typed framing capped by the 0.8 s write bound;
  - SC2.19's ground truth from the captures' box timelines;
  - the phase 1 session covering the captures;
  - `session-submit.ts`'s header contract;
  - one meaning of "settled";
  - phases 2 and 3 split;
  - the stand-in reusing `ClaudeScreen`.

### Implementation phases

Porch ran no consultation for the plan phases in this configuration.

### Review Phase (Round 1, the pull request)

#### Codex: REQUEST_CHANGES
- **Concern**: the stand-in pass and a full real Claude Code run have not been done →
  **N/A** for this round: they come before the merge by the architect's ruling, and are listed under
  Follow-up Items.
- **Concern**: the iPhone keyboard test has not been done → **N/A** for this round: it is the owner's
  test before the merge, arranged by the architect (Follow-up Items).
- **Concern**: dashboard-e2e and Windows CI were still running → **Addressed**: their results are written
  into the pull request's body.
- No code defect named.

#### Claude: APPROVE
- **Concern**: merge preconditions outstanding (as Codex) → **N/A**, as above.
- **Concern**: `session-submit.ts`'s header said Stop always gets through, but the view's Stop waits
  `waitMs` and answers `busy` → **Addressed**: the header now says only `--interrupt` passes a
  `'line'`; the view's keys are holders.
- **Concern**: `AgentPane` kept the `TerminalLink` in a `useMemo`, which React may discard, and a new
  link drops a line in flight → **Addressed**: kept in state, replaced during render when the
  terminal's id changes.
- **Concern**: a slash command with arguments (`/model haiku`) is typed with Claude Code's command menu
  open, and no real run sent one through the page → **Addressed** in part: added to the stand-in pass
  and the real run before the merge (Follow-up Items).
- **Concern**: untrimmed trailing newlines, the `@`-word space past the typed limit, a redundant
  `\u00a0` → **N/A**: the reviewer asked for no action; the write bound covers the extra byte.

## Lessons Learned

### What Went Well

- Measuring first (phase 1) settled two design questions before any code: the framing of long lines and
  which asks reach a hook. It also gave every later phase real captures to replay byte by byte.
- Deciding on a reading in the same synchronous step as the write closed every race the reviewers raised.
  The tests can cut a recording at every byte and show it.
- The real Claude Code runs were stopped by the check itself, never by a dialog. All the owner's files
  were unchanged.

### Challenges Encountered

- Claude Code draws no working sign while text sits in its box. Stop had to refuse there (`box-holds-text`),
  and the stand-in had to learn it after its first real-Tower run.
- The real `/config` panel draws below the echo of its command. A check that looked for the box holding
  the command saw no menu.
- A focus test passed on the Mac and failed on Linux on every retry. The order of two independent events
  (the view taking the focus, the driver's setup click) depended on machine speed.

### What Would Be Done Differently

- Evaluate a guard's inputs before an irreplaceable run. A one-line `node -e` would have shown 4,662 bytes
  under a 4,700 guard. As it was, the second real run stopped on that guard.
- Run the whole contract check against a stand-in before the first real run. Both real runs stopped in code
  that was running for the first time.

### Methodology Improvements

- A contract check that drives a real, paid session would benefit from a stand-in mode in the same script,
  so a dry run passes through every line first.

## Architecture Updates

- Routed: cold, `codev/resources/arch.md`, a new section "Typing and Stop (Spec 2141)" under the
  conversation view. It covers:
  - the wire (control frames on the terminal's own connection, never a size);
  - who takes them (Claude Code terminals only);
  - the settled reading;
  - a line as a `'line'` holder of the per-terminal lock, written only into an empty box;
  - keys as `'operator'` holds;
  - the interrupt watch;
  - the page's modules;
  - the contract.
  Step 1's known limit about Esc is amended to point to the watch.
- Routed: cold, `codev/resources/testing-guide.md`: the input suite, the stand-in, the contract check's
  new items.
- Hot (`arch-critical.md`): no change. Lines and keys keep the hot invariants (the per-terminal lock and
  its order; the render gate untouched). Typing taking no size is subsystem detail.

## Lessons Learned Updates

- Routed: cold, Testing: [From 2141] A guard written for a run that cannot be repeated freely (a real,
  paid or one-time session) is evaluated on its real inputs before the run, not trusted.
  - Applies when: the run needs someone's word or costs money; does not apply when: the run is cheap and
    repeatable.
  - Came from: something that went wrong (the second real contract run stopped on its own guard).
- Routed: cold, Testing: [From 2141] An end-to-end driver's setup clicks move the focus. A test of where
  the page puts the focus restores it after the driver's own clicks, or its result depends on machine
  speed.
  - Applies when: a driver clicks to mount or show things before a focus assertion; does not apply when:
    the assertion is about that click's effect.
  - Came from: something that went wrong (R8.1 passed on the Mac and failed on Linux CI).
- Routed: cold, Testing: [From 2141] Identify a terminal screen by a positive sign of its own (a footer
  below the command's echo), and send no key when nothing identifies it.
  - Applies when: a script sends keys to a real interactive program; does not apply when: the screen is
    the script's own stand-in.
  - Came from: something that went wrong (the first real run read `/config`'s echo as the box) and
    something that went right (no key ever reached an unidentified screen).
- Hot: no change. These lessons are about testing and do not apply across the codebase.

## Flaky Tests

No flaky tests encountered. The CI failures of R8.1 were deterministic on Linux (every retry). They came
from this branch's driver and are fixed above. The Windows `hot-tier.test.ts` failure was deterministic
too, a CRLF bug from main, fixed above.

## Follow-up Items

- Esc closing `/config` on real Claude Code: not verified (runs 4 and 5); why its panel stays open after one
  Esc is not known. (Known since #2290: the first Esc only leaves the panel's search field.)
- 2.1.346 in the versions file: only after a full real pass, with the report's numbers here. Until then the
  stand-in pass (`--stand-in`, `claude-stand-in-scripted.ts`) runs the whole check to its end.
- Issue #2230: answering permissions, questions and plans on their cards (SC2.10–SC2.13).
- The owner's phone test: an iPhone's keyboard over the box, on a scratch Tower (the plan's "before the
  merge"; the architect arranges it).
- The stand-in's placeholder limit (800 characters) is lower than real Claude Code's, which is not
  measured. Its count also differs by one: the stand-in says `+79 lines` for 79 rows, 2.1.346 says
  `+78 lines` (it counts newlines). Neither the check nor Tower reads the count.
