# aspir-2414 thread: typing and sending from the page for Codex agents

## 2026-12-18, specify

- Spawned on issue #2414 (follows #2410). The architect's brief (12:07Z): measure Codex's input box on a
  real running Codex first (their word, on the owner's ruling, for measuring only: the owner's account as
  signed in, a trial folder of my own, the cheapest turns, under half an hour of Codex in all, choose
  nothing on any screen that wants a choice, read only my own sessions' records, nothing left running);
  build on 2410's seam; one input reused on the page; pictures phone first at the gate; dashboard-e2e once
  on the gate head.
- Asked the architect one question: the issue said a line goes "through the same inbox and gate as every
  other message writer", while Claude Code's box (Spec 2141) takes the per-terminal lock as a line holder
  and writes only on a settled reading of an empty prompt, with no inbox row. Answer (12:09Z): my reading
  is right, the brief's wording was wrong; Codex lines take the line holder with Codex's screen profile.
  They corrected the issue's sentence.
- Measurement script: `codev/experiments/2414-codex-input-measurements/measure.mts`, built on the
  confined harness of Issue #2427 (env allow-list, PATH of `node` and `codex` only, folder in no
  repository, `--sandbox read-only`, `--no-daemon`, `-c check_for_update_on_startup=false`), model
  `gpt-6-luna` by `--model` with low reasoning.
- Run 1 never started Codex (a `ps` listing overflowed its buffer; fixed).
- Run 2 (20 s of Codex): the idle-box steps all captured; it then stopped by its own rule, with no key
  sent, at `/status`, which on Codex 0.177.4 opens a panel of account details. The
  session id now comes from Codex's `notify` program given per run (`-c notify=[…]`, which Codex takes),
  so no panel is opened.
- Runs 3 to 7 (about 2.3 more minutes of Codex, 14 turns): the box, lines and pastes, images (PNG, JPEG,
  GIF, WebP), a line typed mid-turn (Enter steers, Tab queues), Esc mid-turn with and without text, Esc
  at an idle box, an approval dialog left unanswered, popups, the 40-column box, Clear it's keys, the
  paste placeholder's threshold (1,000 characters shown, 1,001 a placeholder). Every Codex I started was
  ended (one SIGTERM each, census before and after: none of mine left; two other Codex processes seen
  after run 3 belonged to a consultation running elsewhere). Scratch folders removed by the script.
- Findings that shaped the spec: Codex draws everything inside synchronized frames with the cursor hidden,
  so 2141's whole-frame rule holds as it is; the working sign is the footer's `esc to interrupt`; after
  a resize Codex draws nothing for 2 s (a reading then is stale); a turn stopped before Codex records its
  prompt (0.2 to 0.55 s in) leaves the prompt neither in the record nor back in Codex's box, so the page
  has to give the line back itself (R5.4).
- Surprise: a pasted line ending in `@word` opened Codex's popup, which lists the account's other
  sessions with their folders. Those frames are cut from the committed captures (`scrub.mts`, which
  replays the output to blank the temp folder's path cell by cell and refuses to write anything it can
  still find). One session's `notify` id named no record; found by time and file name instead.
- Spec written: `codev/specs/2414-conversation-view-for-codex-ag.md`, measurements as captured data
  (M1 to M5), per-control table (R1). Left out, per control: Codex's queue (Tab), answering approvals,
  the live card.
- Spec consultation, round 1 (Codex, Claude): both REQUEST_CHANGES. Taken:
  - R5.4 (the stopped line's return) made exact: six conditions, all needed (written whole, not a `/`
    line, not a steer, the only unmatched line on its anchor, a turn started since and ended, the first
    boundary after the anchor an interrupt recorded at or after that turn's start); SC4 names the cases
    that must not return a line. Kept rather than cut: without it the line stays drawn as sent forever.
  - Stop and Codex's approval: Claude Code's ask rule (an `esc to cancel` footer) would match Codex's
    approval footer; a Codex reading now never reports an ask, so Stop is refused there by construction.
  - The hidden-cursor rule narrowed to Codex's approval dialog (other hidden frames are retried).
  - The Issue #2260 Enter-alone case kept for Codex; the resize quiet extends the look (at most 3 s)
    instead of refusing a draft put at a flip; `input-ready` follows the harness; SC8 reworded for the
    word constants that become functions of the program name and the Codex no-box tests.
  - R3.4 was unmeasured (no slash line had been sent). Measured (runs 8 and 9, 23 s, no model turn):
    `/new` pasted runs; an unknown `/name` gets "Unrecognized command" and stays in the box with the
    cursor at its start, where Ctrl+U and Backspace do nothing (run 8 stopped by its own rule there, no
    other key sent); Ctrl+E then Ctrl+U, Ctrl+K, End then Ctrl+U each empty it. So Clear it on Codex leads
    with Ctrl+E (R6.2). Codex time in all: about 2.9 minutes; nothing left running.
  - Not taken: Claude's claim that a pasted `/st` opened no popup (the capture shows the filtered list).
- Plan written (four phases: read Codex's box through a per-harness input profile; write lines,
  keys and drafts; the box on Codex tabs; the stopped line's return). One design choice to flag:
  the profile is required everywhere, never defaulted to Claude Code's, so a forgotten argument
  fails loudly instead of reading Codex as Claude Code. The cost is mechanical edits to Claude
  Code's tests (profile arguments, no assertion changed); SC8 amended to say so. Plan consultation
  (Codex, Claude) running.
- Phase 1 (Codex's box, read) built. Each harness's definition carries an input profile
  (`input/profiles.ts`); `readBox`, drafts, keys and `holdsLine` read through it, and Claude-only
  callers (interrupt watch, account dialog, stuck, interrupt-enter) name Claude Code's explicitly.
  Codex's box counts only with the rule drawn under it. The nine captures are in the package
  (`input/__tests__/codex-captures/`) with a replay; every cut is read. Two things worth knowing:
  the line-session adapter lives in its own module (`line-session.ts`) because a Tower test mocks
  `deliver-line.js` whole; and a cursor show split across two writes (`\x1b[?2` | `5h`) fooled the
  replay's stretch cutter, so the replay asks the mirror for the cursor's state instead. The `@`
  popup's frames are cut from the captures (privacy), so that case is a drawn screen; after the
  `edges` resize Codex showed an empty box for 2 s over a pasted line: Phase 2's to wait out.
- Phase 2 (a resize's quiet) built. `PtySession.lastResizeAt` is set where a resize that changes the
  size reaches the process (`applyGeometry`: a viewer's, the attach re-assertion, each half of a repaint
  nudge); a same-size or dropped one sets nothing. `SessionScreen.drawnSinceResize` falls on a size
  change and rises at the next `CSI ? … 25 … h`, though not for a show fed before the resize and parsed
  after it. Codex's profile has `resizeQuietMs` 3000 (Claude Code's is 0). A reading in the quiet is
  unsettled `resize`; a look that meets it moves its end to the quiet's end plus `BOX_LOOK_MS`, never
  past its own deadline plus 3 s.
  - **Found in the replay, and the spec amended (M5, R4.4, SC6):** Codex's first frame after the 2 s
    quiet is not proof. In `edges` that frame drew the box empty while Codex still held a paste written
    0.8 s before it; the paste was drawn 2 ms later. The plan said the next frame settles the reading,
    and it does when nothing was written meanwhile. With input in the quiet (a person's keys, or a
    message, which bypasses the input signal), only the 3 s end it: `SessionScreen.noteInput()`, called
    from `PtySession.write` for both, keeps `drawnSinceResize` down until the next resize. A terminal's
    reply to Codex's queries (the `\x1b[6n` it sends at a resize; the 2.0 s matches a cursor-position
    query going unanswered) is not counted, or every resize with a viewer attached would wait 3 s.
    The cost is at most 3 s before a line after a resize when someone typed in that quiet.
  - Claude Code's test fakes gain `lastResizeAt: 0` (type only; its quiet is 0, so it is never read).
    The 40-column wrapped-line test now reads at a mark past the quiet (`narrow-two-rows-before-ctrl-u-3`);
    the mark it used sits inside the quiet, where nothing is read.
- Phase 3 (lines, keys and drafts into Codex's box) built. The profile gained its last fields
  (`alwaysPasted`, `shownAsPlaceholder`, `clearLead`, `clearNeedsLastRow`, `handBack`); the line channel
  takes `input(): InputProfile | null` instead of `isClaudeCode()`, and Tower's
  `inputProfileOfTerminal` answers from the harness definition that serves the agent (a Codex Machine
  Manager and a shell get none). A Codex line is one bracketed paste and Enter 80 ms later; a 1,000-char
  line is matched as text and a 1,001-char one as `[Pasted Content N chars]`; a Stop on Codex runs no
  hand-back watch; Clear it presses Ctrl+E first and refuses a cursor above the box's last row
  (`caret-not-at-end`, its own notice, Open terminal and no Clear it). `input-ready` says `{}` for a
  terminal with no profile (it said `drafts: true` before).
  - **Found writing Stop's tests, and the spec amended (M4, R4.3):** the footer's `esc to interrupt`,
    the only working sign the spec named for Codex, is absent for the first 0.8 to 3.3 s of every
    captured turn; until the reply streams Codex says it in its `• Working (0s • esc to interrupt)` row
    above the box. With the footer alone a Stop pressed in the first second of a turn would be refused
    as not working. Codex's profile now reads either, the row only as the nearest row above the box (as
    Claude Code's status line is read); each captured turn reads working 11 to 315 ms after its Enter.
  - The page kept a fixed list of the key refusals it knows and dropped any other, so the new refusal
    would have shown as the generic one. The list is now a record over the `KeyRefusal` type, so a
    refusal added to the type cannot be left out of it again.
  - The captured screens answer for Codex where the line path waits: the `[Image #1]` Codex drew for
    the PNG, and the frames it drew for Ctrl+E then Ctrl+U on the unknown command (`slash-2`), which
    empty the box. A line offered every 100 ms of every capture is written only onto a box with no text
    between its rules; busy only where someone was typing at the terminal around it (the settle).
  - The refusal for a terminal with no profile says it is no agent of a program that takes input from
    the view. Naming that terminal's program would need more than the profile from Tower; the log lines
    of a line, key or draft are unchanged (Claude Code's tests assert them byte for byte).
  - Phase 1's `input` on the harness definition is required; the seam test's toy harness lacked it (a
    type gap only, as vitest does not typecheck). It now says `input: null`.
- Phase 4 (the box on a Codex tab) built. Codex's row in the harness table says `input: true`, so a
  flipped Codex tab lends its terminal's link and the view draws the same box, in the typing line's
  place; the line "Codex takes typing in its terminal." no longer shows for any harness the table lists.
  The box reads the tab's `ProgramWords` (`ProgramContext`): every notice, draft word, sent-line word and
  the image type refusal is a function of the program's name, with Claude Code's text unchanged (the words
  test pins each one, then checks Codex's is the same text naming Codex). The program's own rules ride on
  `ProgramWords` too: `pastedNote` (none for Codex), `staysAsPlaceholder` (Codex: past 1,000 code
  points), `matchesAsPaste` (Codex: never) and `menuCommand` (Codex: none, so `/model` and `/status` go as
  lines). A seam test ties Tower's harness definitions to the table: an input profile exactly where
  `input: true`.
  - **Deviation from the plan's letter:** `startupOpensTerminal` is gone rather than set true for Codex.
    The start-up card now shows Open terminal by `harness.capabilities.input`, the rule the waiting card
    already used, so the two cards cannot disagree.
  - The caret refusal Phase 3 added said "the cursor in the input box"; it now names the program ("the
    cursor in Codex's input box"), so every notice on a Codex tab that names a program names Codex. It
    only ever reaches Codex tabs (Claude Code's profile has no last-row rule).
  - Claude Code's tests: `drafts.test.ts`, `notices.test.ts`, `attachments.test.ts` gain the argument
    `'Claude Code'` and nothing else (checked line by line). `App.agent-pane-off.test.tsx` asserted
    Spec 2410's "a Codex tab lends no link"; it now asserts the link is lent, as for Claude Code.
  - Browser: the Codex scenarios run on the pane fixture's fake connection with the view's tab as a
    Codex agent (`FixtureInputDriver.create(…, 'codex')`): the box, a line and `/model` reaching the
    PTY, `composer-busy` in Codex's words with Clear it, Stop's one Esc, and the view still shown in
    Conversation mode after each, at phone and desktop sizes. SC1's screenshots are a skipped-by-default
    test in `conversation-codex.spec.ts`, taken at the gate.
  - The real-Tower e2e (`spec-2136-conversation.test.ts`, SC-PAGE-4) now expects the box and the start-up
    card's Open terminal; it is in the e2e set the phase checks exclude, so it runs at the review phase.
  - All five conversation browser suites in Chromium: 152 passed, 3 failed in the full run, and all three
    pass alone (4 of 4). None is on a Codex tab: Issue #2226's long press on the icon, SC1.8's "Show
    earlier" (the icon's box was null), and C3's second Stop 4 s after the first (one Esc of two). They
    are load-sensitive under the full run, listed for the review's Flaky Tests.

- Phase 5 (a line stopped before Codex recorded it comes back) built. `stoppedLines` in
  `input/pending.ts` is pure, one named check per condition of R5.4: written whole and not a `/` line;
  sent while the served state said not working; alone on its anchor among this page's unshown lines; a
  turn start served since the send, the agent idle now; the first prompt, reply or interrupt after the
  anchor an interrupt whose record time is at or after that turn start (a time that does not parse, or an
  anchor the page no longer holds, proves nothing); not back before. `useSentLines` keeps each sent line's
  `turnSeen` when the served `turnStart` first moves (the served value goes null at idle), runs the check
  only where `ProgramWords.returnsStopped` (Codex), and hands each line once to the box's new
  `stoppedBack`, which does what a returned line gets: text into an empty box or the history, the images
  from the page's copies, `dismiss`, and the notice "Stopped before Codex took it." with where it went.
  - Read stricter than the plan's letter, both failing safe: condition 2 needs a served state at the send
    (null is not "showed not working"), and condition 4 needs `idle` now (SC4's "once the agent is idle";
    `needs-input` is a turn still on). A "reply" in condition 5 is anything the agent wrote, a thought or a
    tool step too: it can only keep a line from coming back.
  - Fixture `__tests__/conversation/fixtures/codex-early.ts`: the early session's timeline copied from the
    experiment's `records.json` (a test checks it equals the committed file), the entries the allowlist
    gives of a legacy record (the two interrupts only) and the turn starts (`task_started`).
  - Tests: `stopped.test.ts` (26, one per condition broken alone plus the SC4 list); three component tests
    in `codex-tab.test.tsx`: two pages on one agent, only the first sends with an image, page Stop → the
    first box gets text and image back and Codex's notice, the line leaves its list, the second box stays
    empty with no notice; a terminal Stop (no key frame) gives it back, and its prompt recorded later is
    drawn as the record's while the box keeps the text; a steer stays "Sent". Turning `returnsStopped`
    off fails the two return tests (checked).

## 2026-12-18, review

- Context refreshed at enter:review; state file read, `porch next` served the review tasks.
- Main had moved 10 commits (#2449). Merged into the branch with no conflict (`arch.md` and the types
  index touched on both sides). After the merge, `npm run build` in packages/codev and apps/web's test
  typecheck both pass.
- SC-PAGE-4 (the real-Tower e2e edited in Phase 4, deferred to here): `playwright.conversation.config.ts`
  on two scratch Towers (`TOWER_TEST_PORT=4731`, their own HOME, agent-farm and socket folders): 1
  passed. Nothing listening on 4731 or 4732 afterwards.
- SC1 screenshots taken into `codev/reviews/2414-conversation-view-for-codex-ag/`, phone 390 first, then
  desktop 1280: a typed line, the box while Codex works (Stop on), a line refused because Codex's box
  holds text (Clear it, Open terminal). Looked at each: same box, same place, Codex's words. The
  fixture's dev server stopped with the run.
- Review written. Three lessons went to the cold `lessons-learned.md` (Architecture: a required
  per-program profile; Testing: replay a capture cut at every byte; UI/UX: key a page's refusal list by
  its union type). `arch.md` was already updated in Phases 4 and 5. No hot-tier change.
- Still open: dashboard-e2e once on the gate head (SC10), the Windows workflow (terminal resize quiet),
  and the verify run with a real Codex (SC12), which needs the architect's word.
- PR #2457 opened and recorded in porch. Windows workflow dispatched on 1c960b57b (terminal layer) and
  linked in the PR body.
- PR consultation, round 1: Codex REQUEST_CHANGES (only SC10's dashboard run outstanding, and the
  review's placeholder section); Claude APPROVE with five items. Taken, all of them:
  - A Stop on Codex's idle box holding text was refused `box-holds-text`, Claude Code's refusal, whose
    words say the screen cannot tell whether it is working. Codex's screen can (M4), so it is now
    `not-working`, as R5.2 says: the profile gained `workingShownWithText`. Two tests on the captured idle
    screens holding `hello wor`; with Codex's value set back to false, both fail (checked, then
    restored).
  - `deliver-line.ts`'s comment on the lock's hold now states the longer hold after a resize on Codex;
    the experiment's README has the corrected resize finding; a condition in `composer.ts` reordered.
  - codex-line.test.ts (56) and keys.test.ts (48) pass, each run alone; packages/codev's tsc is clean.
- SC10: dispatching `dashboard-e2e.yml` once porch requests the gate, on that head.
- PR CI: Windows workflow on 1c960b57b passed. Unit Tests failed in `codex-box.test.ts`: its one
  `beforeAll` replays all nine Codex captures (about 7 s here, every byte read), and under CI's
  coverage run it took 72 s, past its 60 s limit. Now one hook per capture, each with its own limit
  (120 s), and the one replay inside a test has 30 s. Locally: 6 s plainly, 24 s under coverage, 33
  passed. A test-only change, so dashboard-e2e is dispatched again on the new head.
- dashboard-e2e on 0aa264962: 189 passed, 1 failed (also on each of its 3 retries). The test was Spec
  2141's real-Tower `spec-2141-input.test.ts` SC2.25, still asserting that a Codex agent's terminal is
  refused a line and a key; SC8's list had missed it. It now asserts R8.1. A shell (both routes) and a
  Codex terminal by the machine's root route are `rejected`. By its workspace's route, the Codex stub's
  terminal answers `not-ready` or `busy`, with nothing written: the stub draws no Codex box and never
  shows its cursor, so Tower may first wait out a resize's quiet. The helper `lineAndKey` gained an
  optional wait (10 s here). After a rebuild, run locally on scratch Towers (port 4731): passed, then 3
  of 3 with `--repeat-each 3`; nothing left listening. The superseded dashboard run on e8f9311f5 was
  cancelled; PR checks there were all green.
- SC10: dashboard-e2e run 50346558009 on 7bcfaec6b passed: every part green, no retries, the
  conversation suite 190 passed. PR checks on 7bcfaec6b all green. Windows run 50329194447 (on
  1c960b57b) passed; no platform code changed after it. Review updated; at the `pr` gate.

## Verify (2026-12-18)

- The `pr` gate was approved on the owner's word, relayed by the architect, who also asked for the
  owner's verify-approval (`porch verify --ask`). The owner then ruled the verify `partial`: his own
  Codex as it is, without Codev's reporter (its hooks are not trusted on that machine), nothing trusted
  and nothing written into his Codex home.
- What ran: this head's build (stamp: commit 9e262d8df, nothing uncommitted), started as a trial Tower
  on its own loopback port with scratch state, socket, home and usage folders and Machine Manager off,
  with one empty trial workspace whose architect is a Codex program.
- **On the real Codex (0.177.4): nothing reached its box.**
  - First launch: `--sandbox read-only --no-daemon`, Tower's update key, no bypass flag, his own sign-in.
    Codex's first screen was its folder-trust question for the trial folder ("Trust this folder? …
    Your trust decision will be saved."). Nothing was chosen and no key was sent; the trial was stopped.
  - The one further try allowed: the folder marked untrusted for that launch alone by `-c`. Codex
    refused it at start ("unknown configuration field … for -c/--config. Use a dedicated flag or set
    the key in config.toml") and exited before drawing anything; Tower restarted it every couple of
    seconds until the trial was stopped. No further tries. So no line, refusal, `/name` or Stop was
    seen on the real Codex.
  - His Codex home, read by file names and times only: its settings file unchanged, no session record
    from either launch, one of Codex's per-process temporary folders (first launch, likely one of
    Tower's `codex` checks). Shared log, state and cache files were written in both windows, as the
    other Codex sessions running on the machine write them too; not separable without reading them,
    which was not done. No Codex process was left: the same ones ran before and after each launch.
- **On a stand-in Codex** (draws Codex 0.177.4's measured box, reports as Codex's reporter does, writes
  a Codex record), through the same Tower, page and route, at phone width and wide:
  - A line typed and sent from the page: one paste, then Enter; recorded and shown; the view shows
    the working row with Stop on; Stop sends Esc and the record shows the turn interrupted; the reply
    shows in the view.
  - Stop before the prompt is recorded (the spec's one assumption, R5.4): Stop pressed 141 ms after
    Send, Esc reached the program before it recorded the prompt, the turn ended interrupted, and the
    page put the line back: "Stopped before Codex took it. Your text is back in the box." **Stop and
    this assumption are verified on the stand-in only**: the stand-in reports a stopped turn by
    construction, so whether Codex's own reporter does so before recording the prompt stays unchecked.
  - A refused line: with text in Codex's box (typed at its terminal from another window) and a line in
    the page's box, Send is refused `composer-busy` and Codex's text is kept. The page then reads
    Codex's box and says "Codex's input box holds other text: “…”." with Use the terminal's / Keep
    this one (Issue #2260, as for Claude Code). Keep this one sends Ctrl+E Ctrl+U, empties Codex's
    box, and the page's line then goes; Use the terminal's brings Codex's text into the page's box and
    empties Codex's.
  - An unknown `/name`: Codex says "Unrecognized command" and keeps it in its box with the cursor at
    its start. The next line, typed with the focus kept in the page's box, is refused with the same
    choice; Keep this one empties Codex's box from the cursor at its start, and the line goes. If the
    focus left the page's box first, entering it takes the `/name` back into the page's box instead.
    **The spec's "Clear it" shows only when Tower cannot read Codex's box, or cannot empty it**; the
    stub Tower behind the review's pictures never could read it, so the pictures show Clear it.
  - Without reports (as a Codex launched without Codev's reporter): the view says the reporter is not
    set up and shows no conversation; the box still writes lines; Stop stays off ("State not known
    yet").
- Nothing left running after any trial: each Tower, workspace and scratch folder removed, its port free.
- Seen in passing, not this spec: a Codex architect whose command fails at start is restarted every
  couple of seconds (about a dozen times in its first 20 s; whether it backs off later was not
  watched).

## 2026-12-19, integration review follow-up

- Fast-forwarded the resumed worktree to `1d932abc1`. Porch shows the historic PR approval and a
  pending verify-approval; neither authorizes merging the new head.
- `44617f291` addresses the architect's three review findings. Stopped-line return now requires
  explicitly idle activity **at send time**, with a regression case for `needs-input` then idle.
  The shared architecture bullets describe the selected program's screen and keys and list the
  missing `caret-not-at-end` refusal. Press Enter's placeholder detection now measures the same
  framed text the line path writes, including the space after a final `@` word; original line text
  stays unchanged for matching. The 1,000-character regression failed before that fix and passed
  after it.
- `pnpm install` and `pnpm build` succeeded before tests; line-channel (86 tests) and stopped-line
  return (27 tests) passed. SC12 remains outstanding pending the owner's hook-trust step
  (main-416). No gate approval or merge was performed.
- Dispatched dashboard-e2e run [50456907112](https://github.com/cluesmith/codev/actions/runs/50456907112)
  on `44617f291`. The thread entry stays local until the next PR commit so this check run stays on
  the requested head.
- Dashboard run 50456907112 passed on 44617f291; that head's Unit Tests job did not pass.
- Merged origin/main (8af7d0dd5, after #2474) without conflicts, no rebase. Pushed de1848f5d and
  dispatched dashboard-e2e run [50470476033](https://github.com/cluesmith/codev/actions/runs/50470476033)
  on that head. Still waiting for the owner's scratch hook-trust step (main-417).
- Owner decision main-426 (2026-12-19 09:26 UTC): **skip SC12**. No real-Codex check was run on
  this head, and no Codex home was touched. Page send/reply, steering, Stop, image submission and
  refusal against a real Codex remain unverified on this head. In particular, we have not established
  whether the reporter emits an interruption before a stopped prompt is recorded (R5.4.4). The
  stopped-line return was exercised only with a stand-in that emits the event by construction; if
  the real reporter does not emit it, the page does not return the line. No gate was approved.
- Unit Tests on 44617f291: seven `tower-websocket-line.test.ts` cases returned `rejected` instead
  of `written`. The test replaced the whole delivery module with a fake exporting only
  `deliverLine`, leaving the new pure `lineTextForBox` export missing; LineChannel caught that test
  exception as a rejection. Reproduced all seven locally. Fixed by mocking only delivery and keeping
  the actual exports. WebSocket + line-channel: 112 passed; stopped-line suite: 27 passed; rebuilt
  after the main merge successfully.

## HANDOVER 19 Dec

- Porch: ASPIR 2414, phase `verify`, gate `verify-approval` pending, PR #2457. The historical
  PR-gate approval is not approval of the revised head. Do not approve, run SC12, or merge.
  The architect will review the head and bring it to the owner; follow porch only on a fresh
  explicit decision relayed by the architect.
- Last tested head `93d0d46a4` (includes main `8af7d0dd5` via merge `de1848f5d`):
  all 11 PR checks passed, including Unit Tests; dashboard-e2e run 50470729246 confirmed
  successful on that exact SHA. This handover is the only change after that tested head;
  verify checks on the newly pushed head before reporting it clear.
- Architect's review: `44617f291` answers all three findings: (1) require `sentWhile === 'idle'`
  and reject `needs-input` at send even if idle later, with test; (2) correct the shared Wire,
  settled-reading and Keys bullets in arch.md; (3) reproduce and fix the 1,000-character final
  @-word case by measuring the actual framed text, with regression test.
- Earlier Unit Tests red on `44617f291`: seven WebSocket line tests returned `rejected`
  instead of `written` because their whole-module delivery mock omitted `lineTextForBox`.
  Reproduced locally, corrected the mock in `93d0d46a4`; 112 WebSocket/line-channel and 27
  stopped-line local tests passed, and the final code head's Unit Tests check passed.
- Owner main-426: SC12 skipped; recorded above and in PR body (verified via GitHub). The
  real-Codex send/reply, steer, Stop, image, refusal, and early interruption reporter premise
  remain unverified. Do not touch any Codex home. No gate was approved on the new head.
- No substantive work remains unpushed after this handover is pushed. Untracked builder launch
  and resume files and .claude/hooks/ are session machinery, intentionally untouched. The
  private scratch workspace and agent-farm directory were made but not used by this builder.
- GitHub checking limits communicated by the architect: at least three minutes between checks,
  no watch loops. Await further direction on gate and merge; nothing was merged.

## Verify, 19 Dec (Opus session)

- Merged main `ca7417efd` (PDF attach #2463, #2467) into the branch as `63847f2e9`. Conflicts in 7 files,
  both behaviours kept; in `attachments.ts` main's version was taken whole on the architect's word (its
  refusal names no program). New tests: a Codex tab refuses HEIC with main's sentence and sends a PDF and a
  Markdown file with the line; `codex-line.test.ts` drives a real LineChannel on Codex's captured box and
  sees one paste of the text with `Attached: <path>` lines, then Enter.
- Checks on `63847f2e9`: all 11 PR checks passed; Dashboard E2E 50490214516 dispatched on it; the
  architect reported 12 passed and `codev check pr` CLEAR at 14:31 UTC.
- What I ran and saw on the head: vite with the stub Tower (`CODEV_WEB_FIXTURES=1`, scratch port), a seeded
  Codex conversation, headless Chromium at 390 px. (1) A typed line sent: shown Sent, the line frame
  recorded. (2) A PDF and a HEIC attached: the HEIC refused with main's sentence, the PDF attached, sent with
  the line, drawn by name and size. (3) State pushed to working: Stop on; pressed, one Esc key frame. Server
  stopped afterwards.
- NOT verified: anything against a live Codex. The real-Codex send and reply, steer, Stop, image, refusal
  and early-interruption checks (SC12) were skipped on the Owner's word (main-426). Tower-side behaviour is
  tested on Codex's recorded screens only.
- Decision: the Owner answered main-433 "as recommended" at 14:32 UTC, merge on that basis, relayed by the
  architect; that answers verify-approval. Install is not part of it.
