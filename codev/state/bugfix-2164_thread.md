# bugfix-2164 thread

Issue #2164: after a Tower restart, an idle agent whose replay holds no current frame is held
forever (`busy:no-composer-marker`). Brief from main (2026-12-10 00:47Z): repro first on a scratch
Tower, report the finding before the fix, choose one fix candidate on evidence, POSIX/Windows and
old session processes accounted for, and make a never-clearing hold name its remedy.

## Scratch Tower traps (2026-12-10)

- `CODEV_AGENT_FARM_DIR` does not move the session-process socket dir. That comes only from
  `SHELLPER_SOCKET_DIR` (default `~/.codev/run`, shared with the real Tower). My first scratch Tower
  ran its husk sweep there and reaped pid 91885: childless, over an hour old, no row in the real
  Tower's `global.db` (checked read-only). Stopped within 25 s, reported to main, filed by main as
  #2166. Every later run set `SHELLPER_SOCKET_DIR`.
- My shell carries `CODEV_TOWER_PORT=4100`, `CODEV_BUILDER_WORKTREE` and `CODEV_ARCHITECT_NAME`; a
  scratch Tower inherits them. Unset them (and set the scratch port) before starting one.
- Tower does not reattach a session whose workspace is under `/tmp`, `/private/tmp` or
  `/var/folders`: it SIGTERMs the session process and deletes the row. The scratch workspace must
  live elsewhere; mine was `~/.codev-scratch-2164/ws-kestrel` (invented name, removed afterwards).

## Repro (2026-12-10)

Scratch Tower on port 14164, own state dir, own socket dir. Stand-in app (Python, named
`agy-standin` so the gate resolves the agy profile): renders like a Bubble Tea diff renderer at
80 x 24 (no viewer ever attached, as in the field). It paints its prompt once, and each submitted
line triggers a 700-frame "reply" that rewrites only the transcript rows (rows joined by CRLF,
cursor parked back on the prompt), then idles.

- Message 1 before the restart: delivered.
- Restart the scratch Tower; the session process survives and is reattached ("1 shellper").
- Message 2: `held (busy:no-composer-marker)`. Still held after 5 minutes, escalated
  ("visibility only, not delivered"), never cleared.
- The replay the session process sends (read with a passive client: no RESIZE, DATA or SIGNAL):
  910,438 bytes, 9,994 newlines. It holds no prompt paint, no rule line, no idle hint, no
  alt-screen enter. Fed to a `SessionScreen` at the WELCOME geometry (80 x 24), the mirror shows
  transcript rows 1-20 and blank rows 21-24; `classifyBuffer` with the agy profile says
  `no-composer-marker`. Identical to Tower's verdict.
- Why the current frame is missing: the session process's replay buffer keeps at most 10,000
  lines (`ShellperProcess` default) and 8 MiB. An in-place renderer joins every rewritten row with
  CRLF, so each frame costs about 20 newlines of replay while the screen stays put: 10,000 lines
  is about 500 frames. A row not repainted within the last ~500 frames (here the prompt, which a
  diff renderer leaves alone while a reply streams) is evicted. The replay was line-bounded at
  one ninth of its byte ceiling. Tower's own caps are not involved: the mirror is seeded with the
  full replay (PIR #1354), and the 1 MiB `capRingSeed` applies only to the ring.
- Control, no restart: the replay again holds no prompt, yet message 3 delivered at once. The
  live mirror saw every byte; only a mirror rebuilt from the replay is stale.
- Control, the repaint: SIGWINCH to the stand-in (the PTY's direct child) at the unchanged size,
  which is what the session process does with a SIGNAL 28 frame. The stand-in logged
  `SIGWINCH 80x24 changed=False`, repainted, and the 5-minute hold delivered 2 s later.
- Kernel: on macOS a resize to the same size sends no SIGWINCH (measured with a bare pty pair:
  change, same, same, change gave 2 signals). Re-sending RESIZE at the unchanged size does nothing;
  an explicit signal is needed.

## agy (read from the binary, never run)

Go, Bubble Tea v2 (`cursedRenderer` symbols). Bubble Tea v2 `main` (public source, read by a
web-fetch agent): `checkResize` sends `WindowSizeMsg` on every SIGWINCH without comparing sizes;
`cursedRenderer.resize` calls `Erase()`, and ultraviolet's next `Render` clears and repaints every
row, in both alt-screen and inline modes. agy's embedded version is unknown; an older comment in
that function says it erased only in alt screen or on a width change. Strong evidence, not a
measurement.

## Choice

Candidate 1, the repaint: Tower sends signal 28 through the existing SIGNAL frame once per
reattach, after seeding the mirror. SIGWINCH has been on the session process's allowlist since it
was introduced (Spec 0104, 2026-02-13) and its POSIX path is `process.kill(childPid, sig)`, so every
running session process honours it unchanged. Never on Windows: there the session process's
`kill` tears down the whole session tree for any signal. Reaches only the PTY's direct child (an
architect launched directly, as in the field; not a builder's agent under `.builder-start.sh`'s
bash loop), and only an app that repaints on an unchanged-size SIGWINCH.

Not candidate 2: a replay that always rebuilds the screen needs a terminal emulator inside the
session process, which has no dependencies by design. Dropping the line ceiling would have kept
the frame in this repro, but only widens the window, and only for newly started session processes.

The hold message today: the sender sees "…so this hold will not clear by itself — inspect with
'afx inbox'"; `afx inbox show` says "…— this will not clear on its own". Neither names the remedy
(open the agent's terminal once).

## Redirect (main, 01:05Z) and the measurement

Main asked for a second candidate, 1b: a resize wiggle through the existing RESIZE frame (rows-1,
then back), the thing that cured it in the field, measured beside the signal, directly and under a
bash loop like `.builder-start.sh`, and to ship 1b alone if clean. Measured against a real session
process (`dist/terminal/shellper-main.js`) with the stand-in in two resize modes:

| stand-in | signal 28 | wiggle, back-to-back | wiggle, restore after the app answers |
|---|---|---|---|
| direct, redraws on every SIGWINCH | redraws | redraws | redraws, ends at 24 rows |
| direct, redraws only on a real change (Node's tty) | nothing | nothing | redraws, ends at 24 rows |
| bash loop, redraws on every SIGWINCH | nothing (bash gets it) | redraws | redraws, ends at 24 rows |
| bash loop, change-only | nothing | nothing (the app read 24 both times) | redraws, ends at 24 rows |

So the signal is out, and the wiggle's restore must wait for the app's first output after the
shrink (up to 1 s), not follow it immediately.

## Fix as built (1b alone)

- `PtySession.nudgeRepaint()`: armed only by an adopt-from-replay attach (the three call sites that
  pass a mirror seed), disarmed by any output, spent by one use. Shrinks a row (grows a row at the
  1-row minimum), waits for output up to 1 s, restores to the REQUESTED geometry (so a viewer's
  resize meanwhile wins), then waits for quiet (150 ms, 3 s cap). Goes through the #1482 apply path
  (`applyGeometry`, split out of `resize()`), so the mirror follows both resizes. No wiggle for an
  exited process, a restart wait or a held relaunch. A failed restore retries after 250 ms, 1 s,
  3 s, logging each, then WARNs with the terminal id; it also stays pending for the attach
  re-assert. No input bytes, no signal.
- Delivery: on a `no-composer-marker` / `no-region-end` verdict, `ports.requestRepaint` (live
  binding `requestRepaintForSession`) runs the nudge, and if it touched the terminal the screen is
  read again and the pass carries on as usual. Inline, so the sender's own request benefits; costs
  one wait of at most ~3 s per agent per attach.
- (3): `REDRAW_REMEDY` in the sdk ("open the agent's terminal once …"), in `afx send`'s warning and
  `afx inbox show`'s two can't-verify lines. Not offered for `no-profile`, which no redraw fixes.
- Main's follow-up (01:15Z): bounded restore retries and the edge guards, both in.

## Verification

- Regression test `bugfix-2164-replay-no-frame.test.ts`: real session process (in-process, real
  PTY, 200-line replay), a Node stand-in that redraws only on a real size change, Tower's adopt
  call. With the delivery hook disabled: 3 of 5 fail (held `no-composer-marker`, no wiggle). With it:
  delivers directly and under a bash loop; an app that ignores the resize stays held and is wiggled
  once; an app that drew since the attach is never wiggled.
- Scratch Tower (port 14164, both directories set), the fixed build, nobody opening the terminal:
  1. direct, change-only: after a restart the send triggered one wiggle (80x23, 80x24, both real
     changes to the app), Tower logged `drew`, the message delivered 0.33 s after the send.
  2. direct, the app drew a line (SIGUSR1) after the restart: no wiggle, held `no-composer-marker`,
     the sender warning and `afx inbox show` name the remedy.
  3. direct, an app that ignores resizes: one wiggle (`silent`), held with the remedy; a second
     message in the same attach held with no second wiggle.
  4. bash loop like `.builder-start.sh`, change-only: one wiggle reached the app, `drew`, delivered
     0.33 s after the send.

## #2166 stays out

The fail-fast check itself is a few lines, but the issue also asks for a two-Tower integration
test, docs, and an ownership-marker decision, and it changes Tower start-up for anyone who sets
`CODEV_AGENT_FARM_DIR`. Named in the PR instead.

## PR #2171 and review (2026-12-10)

- Porch's full suite under Node 26.15.0 tripped only on #2161 (stand-in-relay.test.ts). Under Node
  26.3.1, as briefed: once a single load-induced timeout in stub-bin.test.ts (a flake; passes
  alone), then green twice. Every heavy run waited for a 1-minute load of 18 or less (main's rule).
- CMAP round 1: codex COMMENT (link the final-head Windows run), claude APPROVE. Fixed from the
  notes: the arm is spent only once the shrink lands; `unavailable` means nothing changed; the
  restore's redraw is settled; the never-nudged test triggers its draw by signal, not a timer.
- CMAP round 2: codex COMMENT (Windows run pending), claude APPROVE. Fixed: a reconnect no
  longer clears an unspent arm; a reconnect mid-nudge re-asserts the requested size.
- Windows on the final code: attempt 1 lost its runner, attempt 2 hit a peer-pipeline.test.ts
  flake (also seen on spir-2136's run, unrelated code), attempt 3 green.
- #2166 left out (named in the PR).
