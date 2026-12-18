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
