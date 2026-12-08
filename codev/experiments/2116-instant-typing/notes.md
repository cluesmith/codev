# Experiment 2116: Instant typing in Tower's web terminal

**Status**: Complete · **Date**: 2026-12-08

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
  run folder, `/tmp/c2116-<port>` (the recipe of `playwright.peers.config.ts`). Two scratch
  workspaces (`git init`, a fixture file, a `.codev/config.json` with a no-op custom harness): in
  `ws-bash` the architect terminal is plain `bash`, and in `ws-claude` it is Claude Code.
- **Claude Code** runs with the scratch `HOME`, a seeded `~/.claude.json` (onboarding done, both
  folders trusted) and a **fake** API key: no account is used, and nothing is ever submitted. A PTY
  probe confirmed the plan before design (below).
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
| Today | bash, Claude Code | d = 0, 100, 300, 600 ms; reset drop and stall drop at d = 100 | 30 keys at 120 ms intervals (53 in drop runs) |
| A | the box (target-independent) + Enter-to-visible in bash, Alt+Enter-to-visible in Claude Code | same | 30 keys |
| B | bash, Claude Code | same | 30 keys, plus the corpus below |
| Open | bash, Claude Code | d = 0 … 600 | page load to first paint of the screen, bytes replayed (feeds C) |

**B corpus** (fixture text only, no real conversation): plain words; a line long enough to wrap;
Backspace edits; Left arrow then insert mid-line; a `/` command prefix (opens Claude Code's menu);
`@` (file completion); `?` and `!` as first character (Claude Code's help and shell mode, which do
not echo); fast bursts (40 ms between keys) and slow typing (300 ms).

## Environment & Reproduction

- macOS 26 (Darwin 25.6), Node 26.3, Chromium 147 (Playwright 1.59.1's own revision 1217,
  already in the cache: no `playwright install`), headless, viewport 1400×900 (the left-pane
  terminal is 97×55). Claude Code 2.1.339 with a fake API key. bash 5.3 (Homebrew's, first on the scratch
  Tower's `PATH`; `--noprofile --norc`, `PS1='$ '`).
- Codev at this branch's base (`79ff9d08e`, v3.3.8), built from this worktree.
- **Headless Chromium runs frames on demand**: a `requestAnimationFrame` after a key fires within
  about 1 ms (checked against a bare textarea, both headless modes). So the local paints below
  (A's box, B's prediction) read about 1 ms; on a 60 Hz display add up to one frame (16.7 ms,
  8 ms on average). Network-bound paints carry the same correction, so differences hold.
- Delays are added by the proxy on loopback, so "0 ms" is a local Tower: the real relay path adds
  its own on top.

From the worktree root:

```bash
pnpm install --frozen-lockfile && pnpm --filter @cluesmith/codev build
H=codev/experiments/2116-instant-typing/harness
$H/scratch-tower.sh start --port 14310          # scratch Tower :14310, proxy :14311, control :14312
node $H/measure.mjs --run /tmp/c2116-14310 --out codev/experiments/2116-instant-typing/results/raw
node $H/extra-checks.mjs --run /tmp/c2116-14310 --out codev/experiments/2116-instant-typing/results
node $H/summarize.mjs                           # the tables in Results
$H/scratch-tower.sh stop --port 14310 --clean
```

`measure.mjs --only latency|drops|corpus|open|afunc --targets bash|claude --delays 0,100`
runs a subset. The PTY probe: `python3 -I $H/pty-probe.py <claude binary> out.json "hi there"`,
run from a scratch directory.

## Code

Prototype (on this branch only, behind URL flags; nothing changes without `?typing=`):

| File | What |
|---|---|
| `apps/web/src/experiments/typing/flags.ts` | Reads `?typing=a`, `b`, `a,b` and `typinglab=1` from the URL; nothing persists |
| `apps/web/src/experiments/typing/LocalInputLine.tsx` | Candidate A: the input line, its keys, its notices |
| `apps/web/src/experiments/typing/sendLine.ts` | How A's line is framed onto the typed-input path (#1567 framing) |
| `apps/web/src/experiments/typing/inputStore.ts` | A's history and draft in `localStorage`: caps, expiry, what is never kept |
| `apps/web/src/experiments/typing/localEcho.ts` | Candidate B: the predictor and its overlay |
| `apps/web/src/experiments/typing/lab.ts` | Exposes each terminal to the harness (`typinglab=1` only) |
| `apps/web/src/experiments/typing/typing.css` | Styles for the three |
| `apps/web/src/components/Terminal.tsx` | Mounts A and B when flagged; counts keys lost to a closed socket and, with a flag on, says so |
| `apps/web/src/components/App.tsx` | Passes each terminal's tab id (`inputKey`), which keys A's storage |

Harness (`codev/experiments/2116-instant-typing/harness/`):

| File | What |
|---|---|
| `scratch-tower.sh` | Starts and stops the scratch Tower (own state, socket dir and HOME under `/tmp/c2116-<port>`), two scratch workspaces (bash; Claude Code with a fake key) and the proxy; changes the delay; drops the link |
| `delay-proxy.mjs` | The TCP delay proxy, with reset and stall drops |
| `measure.mjs` | All measurements; writes `results/raw/*.json` |
| `extra-checks.mjs` | B at a hidden (`read -s`) prompt, A at a phone-sized touch viewport, and the replay size of a terminal with full scrollback |
| `summarize.mjs` | Tables from the raw results |
| `pty-probe.py` | The pre-design probe of Claude Code's input box in a raw PTY |

## Results

### Answers at a glance

| # | Question (issue #2116) | Answer | Section |
|---|---|---|---|
| 1 | Key-to-paint today, with A and with B, at 0/100/300/600 ms and through a drop | Today a key takes the round trip plus 11–21 ms: 0.2 s at 100 ms, 0.6 s at 300, 1.2 s at 600. A's box and B's predictions paint in about 1 ms at every delay and through both drops. A reset drop loses 27–28 of 53 keys today, with no sign; A loses none | Q1 |
| 2 | A as a prototype one can try; its send path; multi-line, `/`, `@`, single keys | Built behind `?typing=a`. It sends on the typed-input path, because the line is the person's own typing, not mail; framed as #1567 frames a submission. 16 of 16 behaviour checks pass | Q2 |
| 3 | B against Claude Code's input box; the shell reported separately | Plain text is perfect in both: 100% predicted and confirmed at every delay. It misses the error bound: the shell is at 2.5% at 100 ms (one Backspace race) and 0% at 300 ms; Claude Code is at 8.2% and 4.6% (its word wrap, `?`/`!` at an empty box, the same race). It shows a password typed at a hidden prompt | Q3 |
| 4 | C on paper: size, clearing, gain | 0.7–1.7 KB for a fresh terminal, 87 KB for a full 1,000-line scrollback; IndexedDB, keyed by Tower session, cleared on close or after 24 h. Most of the gain on opening is reachable without storing output: a fixed 500 ms client wait is 66% of today's open at 0 ms | Q4 |
| 5 | What is kept on the device, per candidate | A: sent lines and the draft in `localStorage`, per tab, 200 lines, 30 days, never a leading-space or credential-shaped line. B: nothing. C: the screen, in IndexedDB. Hidden input is the gap all three must close | Q5 |
| 6 | Dropped keys | Drop them, with a visible sign. Never hold and send raw keys. Text in A is kept and never sent automatically | Q6 |
| 7 | The mobile input bridge | For text typed in the box, A replaces `TextareaMirror`. It reuses the composition guard and `noteForeignInput`. The phone Ctrl/Cmd keys need routing to the box | Q7 |
| 8 | Recommendation | (1) BUGFIX: paint the replay without the 500 ms wait; (2) BUGFIX: show dropped keys; (3) A as a SPIR, medium. B and C not now | Q8 |

### Verdicts against the hypotheses

| Verdict | Result | Detail |
|---|---|---|
| H0 confirmed | **Confirmed, corrected for stalls** | Today's median rises by 200, 605 and 1,202 ms in bash, and by 200, 601 and 1,202 ms in Claude Code, at d = 100, 300 and 600 (2d = 200, 600, 1,200). A reset drop loses keys with no sign: 27–28 of 53. A **stall** loses none, because TCP delivers the keys up to 3 s late. The hypothesis said "lost" for both kinds; that holds only for reset. |
| A works | **Met** | The box paints at a median of 1 ms with p95 ≤ 2 ms at every delay, and p95 ≤ 8 ms through both drops (bound: 34 / 50 ms). 53 of 53 keys were kept through a reset; the draft survives a reload and a drop; 16 of 16 behaviour checks pass. |
| B holds in a shell | **Missed** at d = 100: 2.5% wrong or flickering, against a 1% bound. Met at d = 300: 0% | Key-to-paint and coverage were met (p95 ≤ 9 ms; 100% of plain keys predicted). All six misses at 100 ms come from one Backspace race. Outside the corpus, a stall caused 6 flickers, and B showed a hidden password. |
| B holds against Claude Code | **Missed**: 8.2% at 100 ms, 4.6% at 300 ms, against a 2% bound | Key-to-paint and coverage were met (p95 ≤ 16 ms; 100% of plain keys). The misses came from Claude Code's word wrap, `?`/`!` typed into an empty box, the Backspace race, a stall and a reconnect. |

On a real 60 Hz display, add up to one frame (16.7 ms) to every local paint above (see Environment). A and B stay inside their bounds.

### Question 1: key-to-paint, today, with A and with B

#### Key-to-paint, median / p95 ms (30 keys at 120 ms per cell)

**bash at a prompt**

| One-way delay | Today | A (box) | A: Enter→line on screen | B (what shows first) | B predicted / confirmed | B echo of the same keys |
|---|---|---|---|---|---|---|
| 0 ms | 11 / 19 | 1 / 1 | 23 | 1 / 1 | 30/30 · 30 | 14 / 21 |
| 100 ms | 211 / 221 | 1 / 1 | 216 | 1 / 2 | 30/30 · 30 | 215 / 220 |
| 300 ms | 616 / 624 | 1 / 2 | 629 | 2 / 9 | 30/30 · 30 | 613 / 620 |
| 600 ms | 1213 / 1222 | 1 / 1 | 1214 | 1 / 9 | 30/30 · 30 | 1214 / 1222 |

**Claude Code input box**

| One-way delay | Today | A (box) | A: Enter→line on screen | B (what shows first) | B predicted / confirmed | B echo of the same keys |
|---|---|---|---|---|---|---|
| 0 ms | 21 / 27 | 1 / 1 | 47 | 1 / 1 | 30/30 · 30 | 21 / 26 |
| 100 ms | 221 / 232 | 1 / 1 | 246 | 1 / 1 | 30/30 · 30 | 222 / 228 |
| 300 ms | 622 / 632 | 1 / 1 | 661 | 3 / 16 | 30/30 · 30 | 624 / 639 |
| 600 ms | 1223 / 1244 | 1 / 1 | 1250 | 1 / 8 | 30/30 · 30 | 1223 / 1232 |


How to read it:

- **Today a key costs the round trip plus the program's own time.** Bash adds 11 ms and Claude Code 21 ms at 0 ms, for its redraw. Each 100 ms of one-way delay adds 200 ms to every key.
- **A's box paints in about 1 ms at every delay.** It is a local textarea. The link's cost moves to the send: Enter to line-on-screen takes one round trip plus framing, 23 ms to 1.2 s in bash. In Claude Code it is 47 ms to 1.25 s for Alt+Enter, which is the paste and Claude Code's redraw (no Enter is sent). That cost is paid once per line, not once per key.
- **B's predictions paint in about 1 ms** (p95 ≤ 16 ms), and the real echo of the same keys arrives exactly when today's would (the last column matches "Today"). B adds no delay to the real echo.

#### A dropped link (d = 100 ms, 53 keys at 120 ms, link down 3 s from key 10)

Fixture typed: `pack my box with five dozen liquor jugs and then some`. In A the line is sent after the reconnect (Enter in bash, Alt+Enter, unsent, in Claude Code); the other modes type straight into the terminal.

| Target | Drop | Mode | The line at the end | Keys lost: closed socket + sent into the dying one | Key-to-paint median / p95 (keys that showed) | B: predicted · confirmed · withdrawn · late | A: box intact · Enter→line ms |
|---|---|---|---|---|---|---|---|
| bash | reset | today | `$ pack my bgs and then some` | 26 + 2 | 215 / 220 | — | — |
| bash | reset | a | (ran; output below it) | 0 (all 53 in the box) | 1 / 8 | — | true · 725 |
| bash | reset | b | `$ pack my bugs and then some` | 25 + 2 | 1 / 7 | 28 · 26 · 0 · 0 | — |
| bash | stall | today | `$ pack my box with five dozen liquor jugs and then some` | 0 + 0 | 226 / 2781 | — | — |
| bash | stall | a | (ran; output below it) | 0 (all 53 in the box) | 1 / 2 | — | true · 234 |
| bash | stall | b | `$ pack my box with five dozen liquor jugs and then some` | 0 + 0 | 220 / 2035 | 16 · 10 · 6 · 6 | — |
| claude | reset | today | `❯ pack my bogs and then some` | 26 + 1 | 223 / 3859 | — | — |
| claude | reset | a | `❯ pack my box with five dozen liquor jugs and then some` | 0 (all 53 in the box) | 2 / 8 | — | true · 250 |
| claude | reset | b | `❯ pack my bogs and then some` | 26 + 1 | 1 / 12 | 18 · 9 · 7 · 0 | — |
| claude | stall | today | `❯ pack my box with five dozen liquor jugs and then some` | 0 + 0 | 225 / 2774 | — | — |
| claude | stall | a | `❯ pack my box with five dozen liquor jugs and then some` | 0 (all 53 in the box) | 1 / 1 | — | true · 241 |
| claude | stall | b | `❯ pack my box with five dozen liquor jugs and then some` | 0 + 0 | 222 / 1922 | 17 · 10 · 7 · 6 | — |


- **Reset.** Today, the 26 keys typed while the socket was closed are lost, plus 1–2 keys written into the socket in the moment before the browser saw it close. Nothing on screen says so: the line just reads `pack my bgs and then some`. B behaves the same, because it does not change what is sent. A kept all 53 keys in the box. Enter after the reconnect sent them: in bash the line ran; in Claude Code it sat in the box, unsent.
- **Stall.** No mode lost anything. Keys typed during the stall appear when it ends (p95 2.8 s, max 3.0 s). Throughout, A's box keeps painting in about 1 ms.
- **Enter to line after a drop** was 234–250 ms in three cases and 725 ms after the bash reset. There is one sample of each, and I did not find why the bash reset figure is higher.

### Question 2: A, how its send reaches the agent, and why that respects the mailbox rule

**Path.** A sends on the **typed-input path**: data frames on the terminal's own websocket, which
Tower hands to `PtySession.handleUserInput` exactly as it hands it keystrokes
(`tower-websocket.ts` → `handleUserInput` → `write`). It never uses the message path
(`/api/send` → mailbox → render gate → `submitMessagePaced`).

**Why that is right.** The rule is that every *message writer* goes through the mailbox and the
gate, and a *human's own typing* does not. A's line is the person's own typing, composed on the
device and released by their own Enter. Sent as a message it would go wrong in three ways: it would
be held while the agent is busy, though Claude Code accepts typed input mid-turn and the person
chose to send it; it would be counted and audited as mail; and it would stop counting as live
input, which Tower uses for the owner's-time count (Spec 2093) and the `'submit'` fast-delivery
trigger (`handleUserInput` → `stopComposing`). On the typed-input path the `\r` that ends the line
trips `stopComposing` as a typed Enter does, and every byte advances `inputSeq`.

**Framing.** A burst of text meets the same paste heuristics a delivered message does, so A frames
it as `message-write.ts` does (#1567), on the client: short single line → one write, Enter 50 ms
later; multi-line or over 256 bytes → one bracketed paste (pieces ≤ 512 bytes, `\n` → `\r`),
Enter 80 ms later, outside the bracket. Bracketed only when the program enabled it
(`term.modes.bracketedPasteMode`). Both programs here enable it (Claude Code, and bash 5.3); in a
shell that does not (macOS's stock bash 3.2), each line runs as it arrives, as a paste would.

**One thing the prototype does not do, and production should.** Today the gate sees a human
composing (`inputSeq`, the input-settle clock, the composer region changing) the whole time they
type, and holds mail. With A, Tower sees nothing until Enter. That is mostly fine: the draft is on
the device, so a delivery into the agent's empty box cannot merge with it. The residual hazard is
the moment of sending: a line that arrives inside a delivery's own text→Enter window (50–130 ms)
lands in the same composer and goes out with the delivery's Enter as one message. This hazard
exists today for a human who starts typing at that instant, and the submit lock deliberately leaves
human typing out (`session-submit.ts`: "the human is the composer's owner"). A makes it rarer: one
write per line, not one per key. Production can close it cheaply. Because a line is a complete
submission (keystrokes are not), Tower can take the per-terminal submit lock for it, as a **leaf
lock only**, on a new control frame (`{type:'line'}`). The line then waits at most the ~130 ms of
an in-flight delivery and never interleaves, and it still bypasses the mailbox and the gate. A
light "composing" presence frame while the box holds text would give the gate today's signal back,
if holding mail during local composition turns out to be wanted.

**Multi-line text.** Shift+Enter makes new lines in the box. Sent as one bracketed paste where the
program supports it, so Claude Code receives it as one message with its newlines (measured: it
shows both lines in its box, unsent, after Alt+Enter). In bash 5.3 both lines arrive as one paste
and run on Enter (measured). In a shell without bracketed paste each line runs as it arrives,
exactly as pasting does today.

**Slash commands and `@` completion.** The box does not reimplement the agent's completion. **Tab**
hands the box's text to the agent plus a Tab and moves focus to the terminal, so the agent's own
menu completes it there (measured: `/hel` + Tab became `/help` in Claude Code's box; `@src/fix` +
Tab completed to the fixture file). The Tab goes as its own write 50 ms after the text: sent in
the same burst, Claude Code's `@` file completion ignored it (found during the run; `/` completion
did not mind). A slash command typed in full and sent with Enter is ordinary text to the box and
arrives as typed.

**Single keys** (menus, yes/no, Esc, arrows). Three routes, all kept:

1. With the box empty, **Enter, Esc, Tab, Ctrl+C** (and Ctrl+D) go straight to the terminal, so
   confirming a menu or interrupting the agent needs no focus change.
2. **Alt+Up / Alt+Down** send arrow keys (in the terminal's cursor mode). Plain Up/Down are history,
   as the brief asks. That is the one conflict: menu navigation needs Alt, or a tap on the terminal.
3. **Clicking the terminal** types into it directly, exactly as today. A adds an input surface and
   takes nothing away. On a phone the existing virtual keys (Esc, Tab, Ctrl, Cmd) still send
   straight to the terminal.

#### A, behaviour checks (d = 100 ms)

| Check | Result | Detail |
|---|---|---|
| draft survives a reload | pass | "draft survives reload" |
| typing continues during a reset drop | pass | "kept through a drop" |
| Enter while disconnected keeps the text and says so | pass | "Not connected, so nothing was sent. Your text is still here: press Enter again once reconnected." |
| nothing was sent on reconnect without a new Enter | pass | {"sentBefore":2,"sentAfterReconnect":2} |
| the draft also survives a reload after the drop | pass | "kept through a drop" |
| Enter after reconnecting sends it | pass |  |
| Up/Down walk the history back to the draft | pass | {"h1":"echo three","h2":"echo two","h0":""} |
| history survives a reload | pass | "echo three" |
| leading-space and credential-shaped lines are not kept | pass | ["kept through a drop","echo one","echo two","echo three"] |
| multi-line in bash: one bracketed paste, both lines run on Enter | pass | {"bracketedPasteMode":true} |
| Enter on an empty box reaches the terminal | pass | {"promptsBefore":4,"promptsAfter":5} |
| Alt+Enter puts the line in Claude Code's box, unsent | pass | "❯ handed off without enter" |
| Tab hands "/hel" to Claude Code, which completes it | pass | {"row":"❯ /help  [command]","focusedXterm":true} |
| Tab hands "@src/fix" to Claude Code's file completion | pass | "❯ see @src/fixture.ts" |
| multi-line reaches Claude Code's box as one bracketed paste, unsent | pass | {"bracketedPasteMode":true,"rows":["❯ line one","  line two "]} |
| Claude Code's box is empty again | pass | "❯" |


### Question 3: B against Claude Code's input box (typing only), and the shell separately

The corpus has 11 items, each typed into an empty line at d = 100 and 300 ms: plain words; a burst at 40 ms per key; slow typing at 300 ms; punctuation; a Backspace edit (`helo`, Backspace, `lo there`, with a second slip); Left arrows, then an insert mid-line; a line long enough to wrap; a `/` prefix (it opens Claude Code's menu); `@` (file completion); and `?` and `!` as the first character (Claude Code's help and shell mode). **Nothing was submitted to Claude Code.** After each item the harness cleared the line from its end (End then Backspace in Claude Code; Ctrl+E, Ctrl+U in bash), then checked that the line was empty before the next item. Enter and Esc were never sent to Claude Code; the A checks used Alt+Enter, which hands text over without submitting it.

#### B against the corpus

| Target | d | Item | Printable keys | Predicted | Confirmed | Withdrawn (first + cascade) | Jumps | Late (flicker) | Erased | Pauses |
|---|---|---|---|---|---|---|---|---|---|---|
| bash | 100 | plain (plain) | 30 | 30 | 30 | 0 (0 + 0) | 0 | 0 | 0 | — |
| bash | 100 | burst (plain) | 29 | 29 | 29 | 0 (0 + 0) | 0 | 0 | 0 | — |
| bash | 100 | slow (plain) | 14 | 14 | 14 | 0 (0 + 0) | 0 | 0 | 0 | — |
| bash | 100 | punctuation (plain) | 28 | 28 | 28 | 0 (0 + 0) | 0 | 0 | 0 | — |
| bash | 100 | backspace | 14 | 12 | 5 | 6 (1 + 5) | 5 | 0 | 1 | Backspace Backspace |
| bash | 100 | midline | 9 | 9 | 9 | 0 (0 + 0) | 0 | 0 | 0 | CSI CSI CSI CSI |
| bash | 100 | wrap | 102 | 102 | 102 | 0 (0 + 0) | 0 | 0 | 0 | — |
| bash | 100 | slash | 5 | 5 | 5 | 0 (0 + 0) | 0 | 0 | 0 | — |
| bash | 100 | at | 8 | 8 | 8 | 0 (0 + 0) | 0 | 0 | 0 | — |
| bash | 100 | question | 4 | 4 | 4 | 0 (0 + 0) | 0 | 0 | 0 | — |
| bash | 100 | bang | 3 | 3 | 3 | 0 (0 + 0) | 0 | 0 | 0 | — |
| bash | 300 | plain (plain) | 30 | 30 | 30 | 0 (0 + 0) | 0 | 0 | 0 | — |
| bash | 300 | burst (plain) | 29 | 29 | 29 | 0 (0 + 0) | 0 | 0 | 0 | — |
| bash | 300 | slow (plain) | 14 | 14 | 14 | 0 (0 + 0) | 0 | 0 | 0 | — |
| bash | 300 | punctuation (plain) | 28 | 28 | 28 | 0 (0 + 0) | 0 | 0 | 0 | — |
| bash | 300 | backspace | 14 | 14 | 13 | 0 (0 + 0) | 0 | 0 | 1 | Backspace Backspace |
| bash | 300 | midline | 9 | 9 | 9 | 0 (0 + 0) | 0 | 0 | 0 | CSI CSI CSI CSI |
| bash | 300 | wrap | 102 | 102 | 102 | 0 (0 + 0) | 0 | 0 | 0 | — |
| bash | 300 | slash | 5 | 5 | 5 | 0 (0 + 0) | 0 | 0 | 0 | — |
| bash | 300 | at | 8 | 8 | 8 | 0 (0 + 0) | 0 | 0 | 0 | — |
| bash | 300 | question | 4 | 4 | 4 | 0 (0 + 0) | 0 | 0 | 0 | — |
| bash | 300 | bang | 3 | 3 | 3 | 0 (0 + 0) | 0 | 0 | 0 | — |
| claude | 100 | plain (plain) | 30 | 30 | 30 | 0 (0 + 0) | 0 | 0 | 0 | — |
| claude | 100 | burst (plain) | 29 | 29 | 29 | 0 (0 + 0) | 0 | 0 | 0 | — |
| claude | 100 | slow (plain) | 14 | 14 | 14 | 0 (0 + 0) | 0 | 0 | 0 | — |
| claude | 100 | punctuation (plain) | 28 | 28 | 28 | 0 (0 + 0) | 0 | 0 | 0 | — |
| claude | 100 | backspace | 14 | 12 | 5 | 6 (1 + 5) | 5 | 0 | 1 | Backspace Backspace |
| claude | 100 | midline | 9 | 9 | 9 | 0 (0 + 0) | 0 | 0 | 0 | CSI CSI CSI CSI |
| claude | 100 | wrap | 102 | 102 | 93 | 9 (1 + 8) | 0 | 0 | 0 | — |
| claude | 100 | slash | 5 | 5 | 5 | 0 (0 + 0) | 0 | 0 | 0 | — |
| claude | 100 | at | 8 | 8 | 8 | 0 (0 + 0) | 0 | 0 | 0 | — |
| claude | 100 | question | 4 | 4 | 0 | 4 (2 + 2) | 0 | 0 | 0 | — |
| claude | 100 | bang | 3 | 3 | 2 | 1 (1 + 0) | 1 | 0 | 0 | — |
| claude | 300 | plain (plain) | 30 | 30 | 30 | 0 (0 + 0) | 0 | 0 | 0 | — |
| claude | 300 | burst (plain) | 29 | 29 | 29 | 0 (0 + 0) | 0 | 0 | 0 | — |
| claude | 300 | slow (plain) | 14 | 14 | 14 | 0 (0 + 0) | 0 | 0 | 0 | — |
| claude | 300 | punctuation (plain) | 28 | 28 | 28 | 0 (0 + 0) | 0 | 0 | 0 | — |
| claude | 300 | backspace | 14 | 14 | 13 | 0 (0 + 0) | 0 | 0 | 1 | Backspace Backspace |
| claude | 300 | midline | 9 | 9 | 9 | 0 (0 + 0) | 0 | 0 | 0 | CSI CSI CSI CSI |
| claude | 300 | wrap | 102 | 102 | 93 | 9 (1 + 8) | 0 | 0 | 0 | — |
| claude | 300 | slash | 5 | 5 | 5 | 0 (0 + 0) | 0 | 0 | 0 | — |
| claude | 300 | at | 8 | 8 | 8 | 0 (0 + 0) | 0 | 0 | 0 | — |
| claude | 300 | question | 4 | 1 | 0 | 1 (1 + 0) | 0 | 0 | 0 | — |
| claude | 300 | bang | 3 | 1 | 0 | 1 (1 + 0) | 1 | 0 | 0 | — |

| Target, delay | Wrong or flickering / predicted | Rate | Plain-text keys predicted | Criterion |
|---|---|---|---|---|
| bash d=100 | 6 / 244 | 2.5% | 101/101 (100%) | ≤ 1% and ≥ 90%: **missed** |
| bash d=300 | 0 / 246 | 0.0% | 101/101 (100%) | ≤ 1% and ≥ 90%: **met** |
| claude d=100 | 20 / 244 | 8.2% | 101/101 (100%) | ≤ 2% and ≥ 90%: **missed** |
| claude d=300 | 11 / 241 | 4.6% | 101/101 (100%) | ≤ 2% and ≥ 90%: **missed** |


What happened, by cause:

1. **Plain text: perfect, in both programs.** Every plain key was predicted and confirmed, at both delays here and at all four in Q1. Claude Code redraws its box with small diffs and parks its hidden cursor at the insertion point (the PTY probe), so its box is as predictable as a shell prompt for plain typing.
2. **A Backspace race, in both programs at 100 ms, none at 300 ms.** The prediction for `o` was still pending when Backspace erased it. The program's echo of `o` then arrived and moved the cursor one cell right, before its echo of the Backspace. B anchored the next `l` on that cursor, one cell too far right. The five keys after it landed one cell off (jumps), and the cascade withdrew them. This is a defect of the prototype, and it depends on timing, which is why it showed at one delay and not the other. The fix is mosh's epoch rule: after an editing key, predict nothing until the program's echo of that key has arrived.
3. **Claude Code word-wraps its box.** At the right edge it moves the whole word to the next line and indents it by two spaces. B predicted the terminal's character wrap, so 9 of 102 keys landed wrong on each long line, at both delays. Bash wraps the way the terminal does: 102 of 102 confirmed. A fix is to stop predicting within a word's length of the right edge, which loses a few predictions per wrapped line.
4. **`?` and `!` in an empty Claude Code box are modes, not text.** `?` opens help and is never echoed; `!` replaces the `❯` prompt with `!` (shell mode). B predicted both as text. Avoiding that needs a per-program rule (don't predict these as the first character in Claude Code), which is exactly the program-specific knowledge B's generality was meant to avoid. `/` and `@` were fine: they echo, then open a menu below.
5. **A stall causes flicker, then silence.** Predictions made during the stall were withdrawn after `max(3 × RTT, RTT + 500 ms)`, about 700 ms. The real echo then arrived when the link came back, so 6 glyphs per target were shown, removed and shown again. B then stayed paused for the rest of the line (36–37 keys not predicted), because each key typed while paused re-arms the pause, and at 120 ms per key the pause never ends while typing continues. Mosh's answer is to time out only on evidence (output that contradicts a prediction), not on silence while nothing arrives at all.
6. **A reconnect misplaces predictions.** Keys typed after the reconnect but before the replayed screen was painted were placed against the old screen: 6 jumps and 7 withdrawn in Claude Code, none in bash. B must stay off from the disconnect until the replay is painted.
7. **Hidden input is shown.** At bash's `read -s` prompt, B drew all 14 characters of a fixture passphrase, dimmed, for 1.3–3.0 s each before withdrawing them (`results/b-hidden-input.png`, fixture text only). This rules B out until it has an echo rule (Q5).

**Shell vs Claude Code.** In a shell B is close to its bound: 0% at 300 ms, and the one miss at 100 ms is a fixable race. Against Claude Code it is not, and the reason generalizes. Every miss sits where the program, not the terminal, decides what a key does: its wrap, its mode keys, its hidden prompts, its screen after a reconnect. Fixing them means teaching B per-program rules, or giving it evidence from Tower (input acknowledgements, the echo flag). That work is what makes B large.

### Question 4: C, the screen kept on the device (on paper)

**What exists today.** On every open and reconnect, Tower sends a serialized snapshot: the screen plus up to 1,000 lines of scrollback (`SCREEN_SCROLLBACK`). The client holds those bytes and paints them after a 500 ms timer (`flushInitialBuffer` in `Terminal.tsx`). The timer exists because the client cannot tell when the replay has ended, and the replay must be written in one piece with fit suppressed.

#### Opening a terminal (reload, warm cache), median of 3, ms

| Target | One-way delay | Page start → socket open | Socket open → first screen bytes | First bytes → painted | Page start → painted | Bytes replayed |
|---|---|---|---|---|---|---|
| bash | 0 | 66 | 1 | 693 | 758 | 688 |
| bash | 100 | 865 | 0 | 689 | 1554 | 688 |
| bash | 300 | 2466 | 0 | 690 | 3156 | 688 |
| bash | 600 | 4867 | 0 | 687 | 5552 | 688 |
| claude | 0 | 68 | 1 | 688 | 757 | 1712 |
| claude | 100 | 865 | 0 | 692 | 1558 | 1756 |
| claude | 300 | 2468 | 0 | 692 | 3161 | 1756 |
| claude | 600 | 4865 | 0 | 689 | 5554 | 1756 |


**A terminal with full scrollback.** Bash printed 3,000 coloured fixture lines, about 80 columns each, and the terminal was opened afresh:

| One-way delay | Bytes replayed | Lines in the buffer | Page start → painted | First bytes → painted |
|---|---|---|---|---|
| 0 ms | 86,612 | 1,057 | 898 ms | 757 ms |
| 100 ms | 86,612 | 1,057 | 1,647 ms | 758 ms |
| 300 ms | 86,612 | 1,057 | 3,242 ms | 761 ms |

**Size of what C would store.** It is what Tower replays: 0.7 KB (fresh bash) to 1.7 KB (fresh Claude Code), and 87 KB for a full 1,000-line scrollback of coloured text. A program heavy on escape codes stores more per line. Tower's own caps bound the worst case: a 1 MB ring seed and an 8 MB replay payload. Ten terminals at full scrollback come to about 1 MB. That rules out `localStorage` (about 5 MB for the whole origin, shared with A) and points to IndexedDB.

**How it is cleared.** Keyed by origin, workspace and tab, as A is, plus Tower's session id, so a stale copy is never painted over a different session. It is deleted when Tower reports the terminal closed, and after 24 hours at most. The same settings action that clears A clears it too, and so does clearing the browser's site data. It is never kept for a terminal whose program has turned echo off (Q5).

**What C gains over today's open.** Today's open costs about 4 round trips before the socket opens: page start → socket open is 66 ms + 8 × d. Then come about 690 ms of client waiting, at every delay. C could paint the stored screen as soon as the app's code runs from cache: once the HTML arrives (two round trips on a fresh connection), or at once with a service worker. At d = 300 ms that brings the first paint from about 3.2 s to about 1.3 s, or about 0.1 s with a service worker. **But what C paints is stale** until the replay arrives, so it can be read but not trusted, and typing still waits for the socket. It also keeps terminal output at rest on the device (Q5).

**Most of that gain needs no storage.** Of the 758 ms an open takes at d = 0, 690 ms is the client holding bytes it already has, and 500 ms of that is the fixed timer. A "replay complete" control frame from Tower would let the client paint at once: 0.5–0.7 s off every open and every reconnect, at every delay, with nothing stored. The same timer also holds the echo of keys typed in the first half second after a reconnect. Cutting the round trips before the socket opens (connect first, fetch the rest after) would take more. What C uniquely adds after those two changes is painting before any network, and saving the replay's bytes on a link limited by bandwidth (the proxy adds delay only, so that is unmeasured: 87 KB is about 0.7 s at 1 Mbit/s).

### Question 5: what is kept on the device

| | A, local input line | B, local echo | C, screen kept (paper) |
|---|---|---|---|
| **What** | Sent lines (history) and the box's unsent text (draft) | Nothing: predictions live in memory and in the DOM until confirmed or withdrawn | The terminal's serialized screen plus scrollback (what Tower replays today) |
| **Where** | `localStorage`, one JSON record per terminal tab | — | IndexedDB (a few hundred KB per terminal is too much for `localStorage`'s ~5 MB origin budget across many terminals) |
| **Key** | origin + page path (Tower, workspace) + tab id (`architect`, a builder's tab, a shell's tab). Not the terminal id, which changes across a Tower restart | — | the same, plus the Tower's session id so a stale copy is never painted over a different session |
| **How long** | History: 200 entries, 8,000 characters each, 30 days. Draft: until sent or cleared, 7 days at most | ≤ the withdraw timeout (≥ RTT + 500 ms) | Until the terminal closes, or a short TTL (24 h) |
| **Cleared by** | "Clear history" on the box (this terminal), `clearAllTypingStores()` (every terminal on this origin; production wants it in a settings menu), the browser's site-data clearing | — | Closing the terminal; the same settings action; site data |

**Secrets.** Typed text can hold secrets, and each candidate fails differently:

- **A keeps what is typed.** Design: a line starting with a space is never kept (the shell's
  `ignorespace` habit), and nor is a line shaped like a credential (`sk-…`, `ghp_…`, `AKIA…`,
  `xox?-…`, a private-key header, `password=`/`token:`…). Both checked (Q2's behaviour checks: the
record kept after the bash checks is 239 bytes, four lines, none of the excluded ones). The draft is kept
  whatever it holds, because losing a half-typed line is the failure A exists to prevent. Storage
  is the same origin's `localStorage` that already holds Tower's key (`codev-tower-key`), so A adds
  no new class of exposure: script on the origin could already read the key. **A's real gap is
  hidden input:** a shell's `sudo` or `read -s` turns echo off, and the box would show a password
  in clear and keep it in the draft. The browser cannot see the PTY's echo flag. Production needs
  Tower to report it (shellper can read the termios `ECHO` bit), so the box can switch to a masked,
  never-stored mode. Agents do not ask for passwords, so this matters for shell tabs.
- **B stores nothing, but shows hidden input.** It predicts characters even where the program has
  turned echo off, so a password typed at a hidden prompt appears on screen, dimmed, until the
  predictions are withdrawn (measured: all 14 characters of a fixture passphrase at bash's `read -s`
prompt, dimmed, for 1.3–3.0 s each; `results/b-hidden-input.png`). Mosh avoids this by predicting only after the server
  has echoed in the current epoch. B needs the same rule, or Tower's echo flag.
- **C stores output at rest.** Terminal output can hold secrets (an `env` dump, a token printed by
  a CLI). Kept on the device, it outlives the session on a shared or borrowed device. It needs the
  shortest TTL that still helps, and clearing on terminal close.

### Question 6: keys typed while disconnected

Two kinds of drop behave differently (measured, Q1):

- **Stall** (the socket stays open, bytes held): nothing is lost today. TCP delivers the keys late
  and in order, and the agent receives them all. Nothing to fix.
- **Reset** (the socket closes): every key typed until the reconnect is lost, with no sign.

**Recommendation: drop them, with a visible sign. Do not hold and send.** A raw key means something
only in the screen it was typed at. After a reconnect the agent may show a permission menu, a
yes/no or a different menu, and a replayed burst would answer it: a `y`, an arrow, an Enter or a
Ctrl+C sent into a screen the person never saw. That can do damage no one can undo, to save some
retyping. Text, where holding is safe, is what A keeps: the draft stays on the device and goes only
on a fresh Enter. So the rule is: **keys are dropped and the person is told; text in A is kept and
never auto-sent.** The prototype shows the sign whenever a typing flag is on: "N keys not sent:
disconnected" over the terminal, cleared by the next key that does reach it. Today's silent drop
is the one option that should not survive.

### Question 7: the mobile input bridge (`imeInput.ts`, `VirtualKeyboard.tsx`)

The bridge exists because xterm's hidden textarea assumes text only grows by appends, while a
phone's keyboard edits committed text (autocomplete, autocorrect, smart punctuation). So it mirrors
what the PTY holds and turns each edit into DELs plus new text (`TextareaMirror`), with careful
floors for text the PTY can no longer retract.

**What A replaces.** For text typed in the box, all of that. A's box is an ordinary textarea, and
nothing reaches the PTY until Enter. The phone keyboard edits the box natively, with autocorrect,
dictation, cursor placement and selection, and the line goes out once, whole. No mirror, no DEL
reconciliation, no divergence to detect. On a phone, A is the simpler and more robust text path.

**What stays, and what A reuses.**

- The bridge itself stays for typing directly into the terminal: A keeps that route open.
- A reuses the bridge's composition guard (`keyCode === 229` / `isComposing`), so an Enter that
  commits an IME composition is not taken as "send".
- A tells the bridge when it changed the PTY line (`noteForeignInput`, as a virtual key does), so
  the bridge's mirror stays honest when someone mixes the two.
- `VirtualKeyboard`'s Esc and Tab keep sending straight to the terminal (`sendRawKey`). Its sticky
  Ctrl and Cmd act only on xterm's `onData` today. With focus in A's box they would type a plain
  letter, so production should route them to the box's empty-box keys (Ctrl then C → `^C`).
- A phone-sized screenshot (`results/a-phone.png`) shows the box and the virtual keys together.

### Question 8: recommendation

Build in this order:

1. **BUGFIX: paint the replay at once.** Tower sends a "replay complete" control frame after the snapshot, and the client paints when it arrives instead of after the fixed 500 ms timer (keep the timer as a fallback for an older Tower). That is 0.5–0.7 s off every open and every reconnect, at every delay, for everyone, with nothing stored on the device. Small: one frame type, one client change, a test.
2. **BUGFIX: say when keys were dropped.** Today a reset drop eats keys silently (Q1). The client already knows: a key arrives in `onData` while the socket is closed. Show "N keys not sent: disconnected" until the next key that does get through (the prototype's badge, without the flag). Small. Independent of A, and it removes the one outcome Q6 rules out.
3. **A, the local input line, as a SPIR.** It met every bound: about 1 ms per key at any delay, nothing lost through a drop, the draft survives a reload. Its send path is settled: typed input, not mail (Q2). Production adds what the prototype leaves out:
   - a Tower `{type:'line'}` control frame that takes the per-terminal submit lock as a leaf lock, so a line never splits a delivery in flight;
   - Tower reporting the PTY's echo flag, so the box masks hidden input and never keeps it;
   - routing the phone's Ctrl and Cmd keys to the box;
   - a setting (off, on, phones only), the clear-history action in a settings menu, and Playwright tests.

   **Size: medium.** About 600 lines of client code exist on this branch. Tower adds perhaps 150–250 lines, with tests. It ships off by default, opt-in per device; whether to turn it on by default for phones is the owner's call once it has been used. It is a SPIR rather than an ASPIR because it adds a Tower frame type and touches the submit lock, which is mailbox territory.
4. **B: not now.** Plain-text prediction works, even against Claude Code. But every miss falls where the program decides what a key does, and B shows hidden passwords (Q3). Getting it under its bounds means epochs and input acknowledgements from Tower, the echo flag, and rules per program. That is large, and A already gives instant typing where it matters most (long prompts, phones) with none of that risk. If it is ever built: shell tabs first, opt-in, on only above a measured round trip (say 150 ms), with Tower-side epochs.
5. **C: not now.** Item 1 delivers most of its measurable gain without keeping terminal output at rest on the device (Q4). Revisit it only if a slow-bandwidth link (a phone on a weak signal) shows the replay's bytes to be the cost.

## What Worked / What Didn't

**Worked**

- **The scratch Tower under `env -i`**, with its own agent-farm directory, socket directory and HOME (the recipe of `playwright.peers.config.ts`), plus a no-op custom harness. It gave real Tower terminals with nothing shared with the live Tower.
- **Claude Code with a fake key and seeded trust.** Its input box can be typed into and tested with no account, and nothing was ever submitted.
- **Probing Claude Code in a raw PTY before designing B.** That is how I learned about its hidden cursor, which shaped both the predictor's anchor and the harness's definition of "visible".
- **A's typed-path framing.** The agent's own `/` and `@` completion work through a Tab hand-off, so the box needs no completion of its own.

**Didn't, and was fixed (each a defect of the experiment's harness or prototype, not of a candidate)**

- **Shellper `listen EINVAL`:** the socket path under `$TMPDIR` was longer than 104 bytes. The run folder moved to `/tmp/c2116-<port>`, which also keeps the machine path out of screenshots.
- **B's first run against Claude Code confirmed 0 of 30 keys.** Focus and mouse reports from xterm (Claude Code enables both) went through `onData` and paused the predictor, which then anchored on a lagging cursor. Ignoring reports and re-arming the pause during keys in flight fixed it: 30 of 30.
- **The harness counted a key as visible too early.** Claude Code's fake cursor is an inverse space, so a typed space looked visible at once. The probe now also requires the cursor to have moved past the text.
- **The corpus's mid-line item left text right of the cursor.** Backspace and Ctrl+U only clear leftwards, so every later item in run 1 ran on a dirty line. Clearing now starts from the line's end, every item checks for an empty line first, and the contaminated run was discarded.
- **The delay proxy scrambled the bytes a stall released.** It used one timer per chunk, and Node does not order timers of different durations. It now keeps one FIFO queue per direction. The first stall results are kept, renamed `drops-run1-reordering-proxy.json`, and are not used. Constant-delay runs were unaffected.
- **Reset runs counted every key after the first lost one as missing.** Keys lost to a closed socket are now taken out of the expected text.
- **Two of A's reconnect checks passed or failed on stale screen text.** The scratch terminal keeps its history between runs, so "is the line on screen?" saw earlier runs' lines. In run 5, Enter was pressed before the reconnect finished: the box correctly kept the text, unsent, and the next check typed `echo one` onto it. The line `kept through a dropecho one` in `results/a-bash.png` is that run. Run 6 counts the sent lines instead of looking for one, and all 16 checks pass on it.
- **A's Tab hand-off of `@src/fix` did nothing**, because the Tab went in the same burst as the text and Claude Code's file completion ignored it. A now sends the Tab as its own write 50 ms later. This is the one finding that changed the prototype's behaviour rather than the harness.
- **The phone check timed out:** the phone layout mounts the terminal only after its tab is tapped. **The hidden-input check first measured B's pause rule, not hidden input:** the pause after Enter outlasted the prompt. It now waits, as a person reading the prompt would.

**Still unexplained:** A's Enter-to-line after the bash reset was 725 ms, against 234–250 ms in the other three drop runs (one sample each).

**Limits of these numbers.** Headless Chromium paints on demand, so add up to one frame for a real display. The delay is added on loopback, with no bandwidth limit, jitter or loss. It is one machine, one Claude Code version (2.1.339), 30 keys per cell, 3 opens per cell, and drops only at d = 100 ms. The differences between candidates are large compared with all of these.

## Next Steps

Owner and architect decisions, not taken here:

1. File the two BUGFIXes in Q8 (replay-complete frame; dropped-key sign). Both are small and independent of the candidates.
2. Decide whether A goes ahead as a SPIR. If it does, its spec starts from Q2, Q5 and Q7 here and from the prototype on `builder/experiment-2116`.
3. Park B and C, with the conditions under which to revisit them (Q8, items 4 and 5).

The prototype stays on this branch, as the brief asks; nothing is merged.

## Rules for the run, checked

| Rule (issue #2116) | How it was kept |
|---|---|
| A scratch Tower on a throwaway port with its own state directory; never the person's Tower on 4100, their home directory or accounts | Tower on 14310, proxy on 14311, control on 14312. `CODEV_AGENT_FARM_DIR`, `SHELLPER_SOCKET_DIR`, `HOME` and usage home all sit under `/tmp/c2116-14310`, started under `env -i`. The proxy and the script refuse port 4100. Claude Code ran with the scratch HOME and a fake key: no account was used, and nothing was submitted. Its startup fetch of remote settings was refused ("authentication rejected (401)", visible in the screenshots), which shows the fake key reached no account |
| No load: a delay proxy and one browser, not a load test | One headless Chromium, one scratch Tower, one proxy, runs one after another. The full suite was not run outside porch (the architect's instruction) |
| No real conversation text, account name or machine path in any fixture, screenshot, issue or PR | Fixture text only (pangrams, `echo one`, `fixture.ts`, a fixture passphrase). Screenshots show only `/tmp/c2116-14310/...` paths, and workspace paths in the raw results are written as `<enc>`. The PTY probe capture has paths scrubbed to `<work>` |
| Do not run `playwright install` | Not run. Playwright 1.59.1's Chromium revision 1217 was already in the cache |
| The prototype stays on the branch; the write-up is the deliverable | The prototype is behind URL flags on `builder/experiment-2116` only; this file is the deliverable |

The architect's three additions: codex was never launched (Claude Code's input box was the only agent tested, typing only); nothing heavier than one browser and one scratch Tower ran; and A can be tried from this folder without touching the live Tower (next section).

## Trying candidate A yourself

From this worktree (`.builders/experiment-2116`), with nothing else needed and the live Tower untouched:

```bash
pnpm install --frozen-lockfile && pnpm --filter @cluesmith/codev build
H=codev/experiments/2116-instant-typing/harness
$H/scratch-tower.sh start --port 14310 --delay 150    # prints two URLs (bash, Claude Code)
```

Open a printed URL with `?typing=a` added. It goes through the delay proxy on port 14311, for example `http://localhost:14311/workspace/<…>/?typing=a`. The box sits under the terminal. Type and press Enter; Up/Down for history; reload to see the draft come back. Shift+Enter makes a new line; Tab hands `/…` or `@…` to the agent's own completion; with the box empty, Enter, Esc, Tab and Ctrl+C go straight to the terminal. Without `?typing=a` the dashboard is exactly today's, so the two can be compared side by side. `?typing=b` shows local echo, and `?typing=a,b` shows both.

```bash
$H/scratch-tower.sh delay 300           # feel a slower link (one-way ms)
$H/scratch-tower.sh drop reset 4000     # drop the link for 4 s (try typing, then Enter)
$H/scratch-tower.sh stop --clean        # stop and delete /tmp/c2116-14310
```

Everything is on localhost. The Claude Code workspace runs with a fake key, so a prompt submitted there only returns an authentication error; no account is involved.
