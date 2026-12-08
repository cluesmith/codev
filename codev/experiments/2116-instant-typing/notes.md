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

### Test bed

```
Chromium (Playwright, headless) ──► delay proxy :P+1 ──► scratch Tower :P ──► shellper ──► bash | Claude Code
                                    (TCP, per-chunk          (own agent-farm dir,
                                     one-way delay both       socket dir, HOME;
                                     ways; drop on demand)    never port 4100)
```

- **Scratch Tower**: `tower-server.js <port>` from this worktree's build, started under `env -i`
  with its own `CODEV_AGENT_FARM_DIR`, `SHELLPER_SOCKET_DIR`, `HOME` and usage home in a fresh
  run folder (the recipe of `playwright.peers.config.ts`). A scratch workspace (`git init`, a
  `.codev/config.json` whose architect is plain `bash` under a no-op custom harness) gives the
  dashboard one terminal; shell tabs give more.
- **Claude Code** runs in a shell tab of the scratch Tower with the scratch `HOME`, a seeded
  `~/.claude.json` (onboarding done, folder trusted) and a **fake** API key: no account is used, and
  nothing is ever submitted. A PTY probe confirmed the plan before design (below).
- **Delay proxy** (`harness/delay-proxy.mjs`): a TCP proxy that holds each chunk for the one-way
  delay in each direction, order kept. A control port sets the delay and starts a drop. Two drops,
  because real links fail two ways:
  - **reset**: every connection is closed and new ones refused for N s (Wi-Fi switch, relay
    restart, sleep). The browser sees `close`; the terminal's backoff reconnects.
  - **stall**: bytes are held, both ways, for N s, then released (a dead spot). The socket stays
    open; TCP delivers late.
- **One browser** driven by `harness/measure.mjs`: real key events from Playwright into the
  dashboard; the page measures (definitions above) and reports.

### What the PTY probe showed (Claude Code 2.1.339, before any design choice)

Claude Code switches to the alternate screen, enables mouse tracking, **hides the terminal cursor
and draws its own** (an inverse-video space). After each redraw it parks the hidden cursor at the
insertion point (`ESC[28;4H` after the first letter), and each keystroke's redraw is a small diff:
the character and the fake cursor one cell on. So a predictor can anchor on the hidden cursor, and
must draw its own cursor, since the real one is hidden. Raw capture:
`results/claude-code-pty-probe.txt` (paths scrubbed).

### Candidate A (prototype, flag `?typing=a`)

A text box under the terminal (`apps/web/src/experiments/typing/LocalInputLine.tsx`).

- **Enter** sends the box's text on the **typed-input path**: data frames on the terminal's own
  websocket, which Tower hands to `PtySession.handleUserInput` like keystrokes. Framed the way
  `message-write.ts` frames a submission (#1567): a short single line as one write, then `\r`
  50 ms later; multi-line or longer than 256 bytes as one bracketed paste (`\n` → `\r` inside,
  pieces ≤ 512 bytes), then `\r` 80 ms later. Bracketed only when the program asked for it
  (`term.modes.bracketedPasteMode`).
- **Shift+Enter** a new line in the box. **Tab** with text sends the text plus a Tab and moves
  focus to the terminal, so the agent's own `/` and `@` completion takes over. **Alt+Enter** puts
  the text in the agent's box without Enter (hand-off for editing there).
- **Empty box**: Enter, Esc, Tab, Ctrl+C go straight to the terminal (confirm a menu, cancel,
  interrupt). Up/Down always browse history; Alt+Up/Down send arrows. Clicking the terminal
  still types into it as today.
- **History and draft** on the device in `localStorage`, keyed by workspace and tab, capped,
  expiring, clearable (details in Results, question 5). A line starting with a space is not kept.
- **While disconnected**: typing works; Enter keeps the text in the box and says it was not sent.
  Nothing is sent on reconnect without a new Enter.

### Candidate B (prototype, flag `?typing=b`)

A predictor (`localEcho.ts`) that draws predicted glyphs in an overlay over xterm, mosh-style:
xterm itself only ever shows what the agent sent.

- Predict only printable characters typed at the cursor, at `cursor + pending`; draw them dim,
  with a predicted cursor after them.
- **Confirm** when xterm's buffer holds the character at that cell (checked after every write).
- **Withdraw** (wrong) when not confirmed within `max(3 × RTT, RTT + 500 ms)`, RTT learned from
  confirmations. On withdrawal, look for the character elsewhere on the cursor's row: found means a
  jump (flicker), not found means it never appeared.
- Backspace over an unconfirmed prediction removes it. Any other non-printable key, a paste, or a
  cursor move pauses prediction until the agent's output has caught up (one RTT of quiet).
- Every prediction is logged with its outcome; the harness reads the log.

### Measurements

| Run | Targets | Conditions | Per run |
|---|---|---|---|
| Today | bash, Claude Code | d = 0, 100, 300, 600 ms; reset drop and stall drop at d = 100 | 30 keys at 120 ms intervals |
| A | the box (target-independent) + Enter-to-visible in bash, Alt+Enter-to-visible in Claude Code | same | 30 keys |
| B | bash, Claude Code | same | 30 keys, plus the corpus below |
| Open | bash, Claude Code | d = 0 … 600 | page load to first paint of the screen, bytes replayed (feeds C) |

**B corpus** (fixture text only, no real conversation): plain words; a line long enough to wrap;
Backspace edits; Left arrow then insert mid-line; a `/` command prefix (opens Claude Code's menu);
`@` (file completion); `?` and `!` as first character (Claude Code's help and shell mode, which do
not echo); fast bursts (40 ms between keys) and slow typing (300 ms).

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
