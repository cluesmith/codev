# experiment-2116 thread — instant typing in Tower's web terminal

## 2026-12-08 hypothesis
- Spawned soft-mode EXPERIMENT. No spec file exists; issue #2116 is the brief (8 questions, 5 rules).
- Architect (main): owner ruled main-160 "experiment". Extra rules: no codex; Claude Code's input box
  is the local-echo test, typing only, never submit; full suite only via porch checks; one browser +
  one scratch Tower max; make candidate A runnable from this folder without touching the live Tower.
- Wrote hypotheses H0/H-A/H-B and the verdict table into codev/experiments/2116-instant-typing/notes.md
  before building anything; committed so the criteria predate the data.

## 2026-12-08 design
- PTY probe (throwaway HOME, fake key, letters only, killed after): Claude Code 2.1.339 is full-screen
  (alt screen + mouse), hides the real cursor, draws a fake inverse cursor, but parks the hidden cursor at
  the insertion point after each redraw. So B can anchor predictions on the hidden cursor.
- Design choices: A sends on the typed-input path (ws data frames → handleUserInput), framed like
  message-write.ts (#1567); B is a mosh-style overlay (xterm only shows agent truth). Two drop flavours:
  reset (sockets closed) and stall (bytes held).

## 2026-12-08 execute
- Scratch Tower: /tmp/c2116-<port> (own agent-farm, HOME, socket dir). First try put it under $TMPDIR:
  shellper failed (socket path > 104 bytes on macOS) and the path leaked into screenshots; moved to /tmp.
- Two scratch workspaces in one scratch Tower: ws-bash (architect = plain bash) and ws-claude
  (architect = Claude Code, fake key, folder pre-trusted). No account, no submit, ever.
- First B run vs Claude Code predicted 17/30 and confirmed 0: xterm sends focus (ESC[I) and mouse reports
  through onData (Claude enables both), which paused prediction, and resumed predictions were anchored on a
  cursor that still lagged in-flight keys. Fixed (ignore reports; re-arm pause while unpredicted keys fly):
  30/30 confirmed. Also fixed a harness false positive (Claude's fake cursor is an inverse space).
- Headless Chromium runs rAF on demand: local paints read ~1 ms; a real 60 Hz display adds ≤16.7 ms.
- Harness defects found and fixed mid-run (all recorded in notes):
  1. corpus "midline" clear left text right of the cursor (Backspace/Ctrl+U only clear leftwards), so
     every later item ran with trailing text; caught when Claude's footer vanished. Clear from the line's
     end now, and every run asserts an empty line first.
  2. delay proxy scrambled bytes released by a stall (one timer per chunk; Node doesn't order timers
     across durations). Now one FIFO queue per direction. Constant-delay latency runs were unaffected.
  3. reset-drop visibility counted every key after the first lost one as invisible; lost keys now leave
     the expected text.
- Latency table (valid, run 1) done: today ≈ 2d + 11–21 ms; A box and B prediction ≈ 1 ms at every d.

## Analyze — 2026-12-08

- Reran drops/corpus/open/A-checks after the proxy fix; added extra checks (B at `read -s`, A on a
  phone viewport, replay size with full scrollback).
- One prototype change came out of the run: A's Tab hand-off now sends the Tab 50 ms after the text,
  because Claude Code's `@` completion ignored a Tab in the same burst.
- Verdicts: H0 confirmed (stalls lose nothing, resets do, silently); A met every bound (16/16 checks);
  B missed its error bound in both targets (shell 2.5% at 100 ms from one Backspace race, 0% at 300;
  Claude Code 8.2%/4.6% from its word wrap, `?`/`!` modes, the race), and shows hidden passwords.
- Biggest surprise: ~690 ms of every open is the client sitting on the replay (a fixed 500 ms timer
  in Terminal.tsx). A replay-complete frame from Tower removes it with nothing stored: most of C's
  gain, as a BUGFIX.
- Recommendation: BUGFIX replay timer → BUGFIX dropped-key sign → A as a SPIR (medium); B and C not now.
- Stopping at experiment-complete for the owner's decision.
